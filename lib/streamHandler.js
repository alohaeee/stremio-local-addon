const path = require('path')

const consts = require('./consts')

const SUPPORTED_TYPES = ['movie', 'series']

function streamHandler(storage, args, cb) {
	var isImdb = args.id.startsWith(consts.PREFIX_IMDB)
	var isKitsu = args.id.startsWith(consts.PREFIX_KITSU)

	if ((!isImdb && !isKitsu) || !SUPPORTED_TYPES.includes(args.type)) {
		return cb(null, { streams: [] })
	}

	var idSplit = args.id.split(':')
	var streams = []

	// Local files with IMDB ID
	if (isImdb) {
		var itemIdLocal = consts.PREFIX_LOCAL + idSplit[0]
		if (storage.indexes.itemId.has(itemIdLocal)) {
			var entries = storage.indexes.itemId.get(itemIdLocal)
			for (var entry of entries.values()) {
				var f = entry.files[0]
				if (args.type === f.type && args.id === getFileVideoId(f)) streams.push({
					id: 'file://' + f.path,
					url: 'file://' + f.path,
					subtitle: consts.STREAM_LOCALFILE_SUBTITLE,
					title: buildStreamTitle(entry, f),
				})
			}
		}
	}

	// Local files with Kitsu ID
	if (isKitsu) {
		var kitsuId = idSplit[1]
		var itemIdLocal = consts.PREFIX_LOCAL + consts.PREFIX_KITSU + kitsuId
		if (storage.indexes.itemId.has(itemIdLocal)) {
			var entries = storage.indexes.itemId.get(itemIdLocal)
			for (var entry of entries.values()) {
				var f = entry.files[0]
				if (args.type === f.type && args.id === getFileKitsuVideoId(f)) streams.push({
					id: 'file://' + f.path,
					url: 'file://' + f.path,
					subtitle: consts.STREAM_LOCALFILE_SUBTITLE,
					title: buildStreamTitle(entry, f),
				})
			}
		}
	}

	for (var k of storage.indexes.itemId.keys()) {
		if (!k.startsWith(consts.PREFIX_BT)) continue

		var entry = storage.indexes.itemId.get(k).values().next().value

		entry.files.forEach(function(f, i) {
			var matches = false

			if (isImdb && f.imdb_id && args.type === f.type) {
				matches = args.id === getFileVideoId(f)
			} else if (isKitsu && f.kitsu_id && args.type === f.type) {
				matches = args.id === getFileKitsuVideoId(f)
			}

			if (!matches) return

			var fileIdx = f.idx !== undefined ? f.idx : i
			var title = buildStreamTitle(entry, f)
			var subs = getTorrentSubtitles(entry, f)

			var stream = {
				title: title,
				infoHash: entry.ih,
				fileIdx: fileIdx,
				id: entry.ih + '/' + fileIdx,
				behaviorHints: {
					filename: path.basename(f.path || f.name),
				}
			}
			if (subs.length) stream.subtitles = subs

			streams.push(stream)
		})
	}

	cb(null, { streams: streams })
}

function getFileVideoId(f) {
	var segments = (f.season && f.episode)
		? [f.imdb_id, f.season, f.episode]
		: [f.imdb_id]
	return segments.join(':')
}

function getFileKitsuVideoId(f) {
	var segments = (f.season && f.episode)
		? [consts.PREFIX_KITSU + f.kitsu_id, f.season, f.episode]
		: [consts.PREFIX_KITSU + f.kitsu_id]
	return segments.join(':')
}

function getTorrentSubtitles(entry, file) {
	if (!entry.subtitles || !entry.subtitles.length || !entry.ih) return []

	var videoBase = path.basename(file.path || file.name).replace(/\.\w{2,4}$/, '')
	var ENGINE_URL = 'http://127.0.0.1:11470'

	return entry.subtitles.filter(function(sub) {
		var subBase = path.basename(sub.path).replace(/\.\w{2,4}$/, '')
		return subBase === videoBase
	}).map(function(sub) {
		return {
			id: entry.ih + ':' + sub.idx,
			url: ENGINE_URL + '/' + entry.ih + '/' + sub.idx,
			lang: sub.lang || guessSubLang(sub.path) || 'und'
		}
	})
}

function guessSubLang(filepath) {
	var lower = filepath.toLowerCase()
	if (/\brus\b|\brussian\b|\brus\s*sub/.test(lower)) return 'rus'
	if (/\beng\b|\benglish\b|\beng\s*sub/.test(lower)) return 'eng'
	if (/\bjpn\b|\bjapanese\b/.test(lower)) return 'jpn'
	if (/\bukr\b|\bukrainian\b/.test(lower)) return 'ukr'

	var name = path.basename(lower)
	var m = name.match(/\.(\w{2,3})\.\w{2,4}$/)
	if (m) {
		var map = {
			'en': 'eng', 'eng': 'eng', 'ru': 'rus', 'rus': 'rus',
			'ja': 'jpn', 'jp': 'jpn', 'jpn': 'jpn', 'uk': 'ukr', 'ukr': 'ukr',
		}
		if (map[m[1]]) return map[m[1]]
	}
	return null
}

function buildStreamTitle(entry, file) {
	var parts = [path.basename(file.path)]

	var meta = []

	// Media info line: resolution, source, codec
	if (entry.mediaInfo) {
		var mi = entry.mediaInfo
		var infoParts = [mi.resolution, mi.source, mi.codec].filter(Boolean)
		if (infoParts.length) meta.push(infoParts.join(' '))
	}

	// Audio info
	if (entry.audioTracks && entry.audioTracks.length) {
		var groups = entry.audioTracks
			.map(function(t) { return t.group })
			.filter(Boolean)
			.filter(function(g, i, arr) { return arr.indexOf(g) === i })
		if (groups.length) meta.push('Audio: ' + groups.join(', '))
	} else if (entry.mediaInfo && entry.mediaInfo.audio) {
		var audioParts = [entry.mediaInfo.audio]
		if (entry.mediaInfo.audioChannels) audioParts.push(entry.mediaInfo.audioChannels)
		if (entry.mediaInfo.languages && entry.mediaInfo.languages.length) {
			audioParts.push(entry.mediaInfo.languages.join(', '))
		}
		meta.push('Audio: ' + audioParts.join(' '))
	}

	// Subtitles info
	if (entry.subtitles && entry.subtitles.length) {
		var langs = entry.subtitles
			.map(function(s) { return s.lang })
			.filter(Boolean)
		var uniqueLangs = langs.filter(function(l, i) { return langs.indexOf(l) === i })
		if (uniqueLangs.length) {
			meta.push('Subs: ' + uniqueLangs.join(', ').toUpperCase())
		} else {
			meta.push('Subs: ' + entry.subtitles.length + ' file(s)')
		}
	}

	if (meta.length) parts.push(meta.join(' | '))

	return parts.join('\n')
}

module.exports = streamHandler
