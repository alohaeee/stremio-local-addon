const parseTorrent = require('parse-torrent')
const fs = require('fs')
const path = require('path')
const nameToImdb = require('name-to-imdb')
const promisify = require('util').promisify
const consts = require('./consts')
const animeResolver = require('./animeResolver')

function indexFile(fPath, cb) {
	if (fPath.match('\.torrent$')) {
		indexTorrent(fPath, cb)
		return
	}

	if (!fPath.match(consts.INTERESTING_FILE)) {
		cb(null, { files: [] })
		return
	}

	fs.stat(fPath, function(err, stat) {
		if (err) return cb(err)

		var file = {
			path: fPath,
			name: path.basename(fPath),
			length: stat.size,
		}

		processFile(file, function(err, f) {
			if (err) return cb(err)

			if (!f.imdb_id && !f.kitsu_id) return cb(null, { files: [] })

			var itemId = f.imdb_id
				? consts.PREFIX_LOCAL + f.imdb_id
				: consts.PREFIX_LOCAL + consts.PREFIX_KITSU + f.kitsu_id

			var entry = {
				dateModified: stat.mtime,
				itemId: itemId,
				name: f.parsedName || f.name,
				files: [f],
			}

			var companions = discoverCompanionFiles(fPath)
			if (companions.subtitles.length) entry.subtitles = companions.subtitles
			if (companions.audioTracks.length) entry.audioTracks = companions.audioTracks

			return cb(null, entry)
		})
	})
}

function indexTorrent(fPath, cb) {
	fs.readFile(fPath, function(err, buf) {
		if (err) return cb(err)

		var torrent
		try {
			torrent = parseTorrent(buf)
		} catch(e) {
			return cb(e)
		}

		indexParsedTorrent(torrent, cb)
	})
}

function indexParsedTorrent(torrent, cb) {
	torrent = torrent || {}

	var ih = (torrent.infoHash || "").toLowerCase()
	var name = torrent.name

	var allFiles = (torrent.files || []).map(function(f, i) {
		f.idx = i
		return f
	})

	var videoFiles = allFiles.filter(function(x) {
		return x.path.match(consts.INTERESTING_FILE)
	})

	var subtitleFiles = allFiles.filter(function(x) {
		return x.path.match(consts.SUBTITLE_FILE)
	})

	if (!videoFiles.length) {
		cb(null, { files: [] })
		return
	}

	var procFile = promisify(processFile)

	Promise.all(videoFiles.map(function(f) { return procFile(f) }))
	.then(function(processedFiles) {
		var hasId = processedFiles.some(function(f) { return f.imdb_id || f.kitsu_id })

		if (hasId) return processedFiles

		return animeResolver.resolveAnime(name)
		.then(function(animeResult) {
			if (!animeResult) return processedFiles

			processedFiles.forEach(function(f) {
				f.kitsu_id = animeResult.kitsu_id
				if (animeResult.imdb_id) f.imdb_id = animeResult.imdb_id
				f.type = animeResult.type || 'series'
				f.parsedName = animeResult.name

				var fileParsed = animeResolver.parseFilename(f.path || f.name)
				if (fileParsed) {
					f.season = animeResult.season != null ? animeResult.season : (fileParsed.season || 1)
					f.episode = fileParsed.episode
				}
			})

			return processedFiles
		})
		.catch(function() { return processedFiles })
	})
	.then(function(processedFiles) {
		var parsed = animeResolver.parseFilename(name || '')

		var entry = {
			itemId: 'bt:' + ih,
			ih: ih,
			name: name,
			files: processedFiles,
			sources: torrent.announce ? getSources(torrent) : null,
		}

		if (subtitleFiles.length) {
			entry.subtitles = subtitleFiles.map(function(f) {
				return {
					idx: f.idx,
					path: f.path,
					name: f.name || path.basename(f.path),
					length: f.length,
					lang: detectSubtitleLang(f.path)
				}
			})
		}

		// Media info from ptt fork (resolution, codec, audio, languages, source)
		if (parsed.resolution || parsed.codec || parsed.audio || parsed.source) {
			entry.mediaInfo = {}
			if (parsed.resolution) entry.mediaInfo.resolution = parsed.resolution
			if (parsed.codec) entry.mediaInfo.codec = parsed.codec
			if (parsed.audio) entry.mediaInfo.audio = parsed.audio
			if (parsed.audioChannels) entry.mediaInfo.audioChannels = parsed.audioChannels
			if (parsed.source) entry.mediaInfo.source = parsed.source
			if (parsed.languages && parsed.languages.length) entry.mediaInfo.languages = parsed.languages
		}

		cb(null, entry)
	})
	.catch(cb)
}

function processFile(f, cb) {
	var parsed = animeResolver.parseFilename(f.path || f.name)

	// Anime-style files: group tag, anitomy-only episode, or type like SP/OVA
	if (parsed.isAnimeStyle && parsed.title) {
		return tryAnimeResolver(f, parsed, cb)
	}

	// Standard files with title — try videoNameParser + nameToImdb, anime fallback
	if (parsed.title) {
		return tryStandardThenAnime(f, parsed, cb)
	}

	cb(null, f)
}

function tryStandardThenAnime(f, parsed, cb) {
	if (!parsed.title) {
		return tryAnimeResolver(f, parsed, cb)
	}

	var type = (parsed.season != null && parsed.episode != null) ? 'series' : 'movie'

	nameToImdb({
		name: parsed.title,
		year: parsed.year,
		type: type,
	}, function(err, imdbId) {
		if (imdbId) {
			f.parsedName = parsed.title
			f.type = type
			f.imdb_id = imdbId
			if (parsed.season != null) f.season = parsed.season
			if (parsed.episode != null) f.episode = parsed.episode
			return cb(null, f)
		}

		tryAnimeResolver(f, parsed, cb)
	})
}

function tryAnimeResolver(f, parsed, cb) {
	animeResolver.resolveAnime(f.path || f.name)
	.then(function(result) {
		if (result) {
			f.parsedName = result.name
			f.type = result.type || 'series'
			f.kitsu_id = result.kitsu_id
			if (result.imdb_id) f.imdb_id = result.imdb_id
			f.season = result.season
			f.episode = result.episode
		}
		cb(null, f)
	})
	.catch(function() { cb(null, f) })
}

function detectSubtitleLang(filepath) {
	var name = path.basename(filepath).toLowerCase()

	var langMatch = name.match(/\.(\w{2,3})\.\w{2,4}$/)
	if (langMatch) {
		var code = langMatch[1]
		var langMap = {
			'en': 'eng', 'eng': 'eng', 'english': 'eng',
			'ru': 'rus', 'rus': 'rus', 'russian': 'rus',
			'ja': 'jpn', 'jp': 'jpn', 'jpn': 'jpn', 'japanese': 'jpn',
			'es': 'spa', 'spa': 'spa', 'spanish': 'spa',
			'fr': 'fre', 'fre': 'fre', 'french': 'fre',
			'de': 'ger', 'ger': 'ger', 'deu': 'ger', 'german': 'ger',
			'it': 'ita', 'ita': 'ita', 'italian': 'ita',
			'pt': 'por', 'por': 'por', 'portuguese': 'por',
			'zh': 'chi', 'chi': 'chi', 'chinese': 'chi',
			'ko': 'kor', 'kor': 'kor', 'korean': 'kor',
			'ar': 'ara', 'ara': 'ara', 'arabic': 'ara',
			'uk': 'ukr', 'ukr': 'ukr', 'ukrainian': 'ukr',
		}
		if (langMap[code]) return langMap[code]
	}

	// Use ptt fork for language detection from filename
	var pttParsed = animeResolver.parseFilename(filepath)
	if (pttParsed.languages && pttParsed.languages.length === 1) {
		var pttLangMap = {
			'english': 'eng', 'russian': 'rus', 'japanese': 'jpn',
			'spanish': 'spa', 'french': 'fre', 'german': 'ger',
			'italian': 'ita', 'portuguese': 'por', 'chinese': 'chi',
			'korean': 'kor', 'arabic': 'ara', 'ukrainian': 'ukr',
			'hindi': 'hin', 'polish': 'pol', 'dutch': 'dut',
			'turkish': 'tur', 'thai': 'tha', 'vietnamese': 'vie',
		}
		return pttLangMap[pttParsed.languages[0]] || pttParsed.languages[0]
	}

	if (/\beng(?:lish)?\b/i.test(name)) return 'eng'
	if (/\brus(?:sian)?\b/i.test(name)) return 'rus'
	if (/\bjpn|japanese|japan\b/i.test(name)) return 'jpn'
	if (/\bukr(?:ainian)?\b/i.test(name)) return 'ukr'

	return null
}

function discoverCompanionFiles(videoPath) {
	var result = { subtitles: [], audioTracks: [] }
	var videoDir = path.dirname(videoPath)
	var videoBase = path.basename(videoPath, path.extname(videoPath))

	scanDirForCompanions(videoDir, videoBase, result)

	try {
		var siblings = fs.readdirSync(videoDir)
		siblings.forEach(function(name) {
			var fullPath = path.join(videoDir, name)
			try {
				if (!fs.statSync(fullPath).isDirectory()) return
			} catch (e) { return }

			scanDirForCompanions(fullPath, videoBase, result)

			try {
				fs.readdirSync(fullPath).forEach(function(subName) {
					var subPath = path.join(fullPath, subName)
					try {
						if (fs.statSync(subPath).isDirectory()) {
							scanDirForCompanions(subPath, videoBase, result, name + '/' + subName)
						}
					} catch (e) { /* skip */ }
				})
			} catch (e) { /* skip */ }
		})
	} catch (e) { /* skip */ }

	return result
}

function scanDirForCompanions(dir, videoBase, result, groupLabel) {
	try {
		var files = fs.readdirSync(dir)
	} catch (e) { return }

	files.forEach(function(file) {
		var fileBase = path.basename(file, path.extname(file))
		if (fileBase !== videoBase) return

		var fullPath = path.join(dir, file)

		if (consts.SUBTITLE_FILE.test(file)) {
			var lang = detectSubtitleLang(fullPath)
			if (!lang && groupLabel) lang = detectLangFromDirName(groupLabel)
			if (!lang) lang = detectLangFromDirName(path.basename(dir))
			result.subtitles.push({
				path: fullPath,
				name: file,
				lang: lang,
				group: groupLabel || null,
			})
		}

		if (consts.AUDIO_FILE.test(file)) {
			result.audioTracks.push({
				path: fullPath,
				name: file,
				group: groupLabel || path.basename(dir),
			})
		}
	})
}

function detectLangFromDirName(dirName) {
	if (!dirName) return null
	var lower = dirName.toLowerCase()
	if (/\brus\b|\brussian\b|\bрус\b/.test(lower)) return 'rus'
	if (/\beng\b|\benglish\b/.test(lower)) return 'eng'
	if (/\bjpn\b|\bjapanese\b|\bjap\b/.test(lower)) return 'jpn'
	if (/\bukr\b|\bukrainian\b/.test(lower)) return 'ukr'
	if (/\bspa\b|\bspanish\b/.test(lower)) return 'spa'
	if (/\bfre\b|\bfrench\b/.test(lower)) return 'fre'
	if (/\bger\b|\bgerman\b/.test(lower)) return 'ger'
	if (/\bchi\b|\bchinese\b/.test(lower)) return 'chi'
	if (/\bkor\b|\bkorean\b/.test(lower)) return 'kor'
	return null
}

function getSources(t) {
	return [ 'dht:'+t.infoHash ]
	.concat(t.announce.map(function(x) { return 'tracker:'+x }))
}


module.exports = {
	indexFile,
	indexParsedTorrent
}
