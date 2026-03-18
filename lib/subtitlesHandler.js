const path = require('path')
const consts = require('./consts')

function subtitlesHandler(storage, engineUrl, addonBaseUrl, args, cb) {
	if (!args.id) return cb(null, { subtitles: [] })

	var isImdb = args.id.startsWith(consts.PREFIX_IMDB)
	var isKitsu = args.id.startsWith(consts.PREFIX_KITSU)
	if (!isImdb && !isKitsu) return cb(null, { subtitles: [] })

	var idParts = args.id.split(':')
	var subtitles = []

	// Torrent subtitles are served via stream.subtitles in streamHandler,
	// not here — the engine must be actively streaming the torrent.

	// Local subtitle files from companion discovery or filesystem scan
	var localItemIds = []
	if (isImdb) localItemIds.push(consts.PREFIX_LOCAL + idParts[0])
	if (isKitsu) localItemIds.push(consts.PREFIX_LOCAL + consts.PREFIX_KITSU + idParts[1])

	localItemIds.forEach(function(itemIdLocal) {
		if (!storage.indexes.itemId.has(itemIdLocal)) return

		var entries = storage.indexes.itemId.get(itemIdLocal)
		for (var entry of entries.values()) {
			var f = entry.files && entry.files[0]
			if (!f) continue

			var fileMatches = matchesVideoId(f, args, idParts, isImdb, isKitsu)
			if (!fileMatches) continue

			if (entry.subtitles && entry.subtitles.length) {
				entry.subtitles.forEach(function(sub) {
					subtitles.push({
						id: 'local:' + sub.path,
						url: localSubUrl(addonBaseUrl, sub.path),
						lang: sub.lang || guessLangFromPath(sub.path) || 'und',
					})
				})
				continue
			}

			if (!f.path) continue

			var dir = path.dirname(f.path)
			var baseName = path.basename(f.path, path.extname(f.path))
			var localSubs = findLocalSubtitles(dir, baseName, addonBaseUrl)
			localSubs.forEach(function(sub) {
				subtitles.push(sub)
			})
		}
	})

	cb(null, { subtitles: subtitles })
}

function localSubUrl(addonBaseUrl, filePath) {
	var id = Buffer.from(filePath, 'utf8').toString('base64url')
	return addonBaseUrl + '/local-sub/' + id
}

function matchesVideoId(f, args, idParts, isImdb, isKitsu) {
	if (args.type && args.type !== f.type) return false

	if (isImdb && f.imdb_id) {
		var videoId = getFileVideoId(f)
		return args.id === videoId
	}

	if (isKitsu && f.kitsu_id) {
		var videoId = getFileKitsuVideoId(f, idParts)
		return args.id === videoId
	}

	return false
}

function getFileVideoId(f) {
	var segments = (f.season && f.episode)
		? [f.imdb_id, f.season, f.episode]
		: [f.imdb_id]
	return segments.join(':')
}

function getFileKitsuVideoId(f, idParts) {
	var segments = (f.season && f.episode)
		? [consts.PREFIX_KITSU + f.kitsu_id, f.season, f.episode]
		: [consts.PREFIX_KITSU + f.kitsu_id]
	return segments.join(':')
}

function findLocalSubtitles(dir, baseName, addonBaseUrl) {
	var subs = []
	var fs = require('fs')

	try {
		var files = fs.readdirSync(dir)
	} catch (e) {
		return subs
	}

	files.forEach(function(file) {
		if (!consts.SUBTITLE_FILE.test(file)) return
		if (!file.startsWith(baseName)) return

		var fullPath = path.join(dir, file)
		var lang = guessLangFromPath(file)
		subs.push({
			id: 'local:' + fullPath,
			url: localSubUrl(addonBaseUrl, fullPath),
			lang: lang || 'und',
		})
	})

	return subs
}

function stripExt(filename) {
	return filename.replace(/\.\w{2,4}$/, '')
}

function guessLangFromPath(filepath) {
	var lower = filepath.toLowerCase()
	var name = path.basename(lower)

	var langMatch = name.match(/\.(\w{2,3})\.\w{2,4}$/)
	if (langMatch) {
		var code = langMatch[1]
		var map = {
			'en': 'eng', 'eng': 'eng', 'ru': 'rus', 'rus': 'rus',
			'ja': 'jpn', 'jp': 'jpn', 'jpn': 'jpn',
			'es': 'spa', 'spa': 'spa', 'fr': 'fre', 'fre': 'fre',
			'de': 'ger', 'ger': 'ger', 'it': 'ita', 'ita': 'ita',
			'pt': 'por', 'por': 'por', 'zh': 'chi', 'chi': 'chi',
			'ko': 'kor', 'kor': 'kor', 'uk': 'ukr', 'ukr': 'ukr',
		}
		if (map[code]) return map[code]
	}

	if (/\beng(?:lish)?\b/.test(name)) return 'eng'
	if (/\brus(?:sian)?\b/.test(name)) return 'rus'
	if (/\bjpn|japanese\b/.test(name)) return 'jpn'

	// Check directory names in the full path
	if (/\brus(?:sian)?\b|\brus\s*sub/.test(lower)) return 'rus'
	if (/\beng(?:lish)?\b|\beng\s*sub/.test(lower)) return 'eng'
	if (/\bjpn|japanese|\bjap\b/.test(lower)) return 'jpn'
	if (/\bukr(?:ainian)?/.test(lower)) return 'ukr'
	if (/\bspa(?:nish)?/.test(lower)) return 'spa'
	if (/\bfre(?:nch)?/.test(lower)) return 'fre'
	if (/\bger(?:man)?/.test(lower)) return 'ger'
	if (/\bchi(?:nese)?/.test(lower)) return 'chi'
	if (/\bkor(?:ean)?/.test(lower)) return 'kor'

	return null
}

module.exports = subtitlesHandler
