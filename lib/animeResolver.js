const fetch = require('node-fetch')
const { parse: anitomyParse } = require('anitomy')
const ptt = require('parse-torrent-title')

const KITSU_API = 'https://kitsu.io/api/edge'
const KITSU_ADDON_API = 'https://anime-kitsu.strem.fun'

const cache = new Map()
const CACHE_TTL = 24 * 60 * 60 * 1000

function getCached(key) {
	var item = cache.get(key)
	if (!item) return undefined
	if (Date.now() - item.time > CACHE_TTL) {
		cache.delete(key)
		return undefined
	}
	return item.value
}

function setCache(key, value) {
	cache.set(key, { value, time: Date.now() })
	return value
}

// Primary parser: anitomy for title/episode extraction
// Secondary: ptt fork for metadata (resolution, codec, audio, languages, source)
// Always operates on basename to avoid directory names polluting results
function parseFilename(filepath) {
	var basename = filepath
	var sep = Math.max(basename.lastIndexOf('/'), basename.lastIndexOf('\\'))
	if (sep !== -1) basename = basename.slice(sep + 1)

	var a = anitomyParse(basename)
	var p = ptt.parse(basename)

	var year = a.year || p.year || null
	var episode = a.episode && a.episode.number != null ? a.episode.number : null
	var season = a.season != null ? a.season : null

	// anitomy sometimes mistakes year for episode number
	if (episode != null && year != null && episode === year) {
		episode = null
	}

	if (season == null && p.seasons && p.seasons.length) {
		season = p.seasons[0]
	}
	if (episode == null && p.episodes && p.episodes.length) {
		episode = p.episodes[0]
	}

	if (season == null && episode != null) {
		season = a.type === 'SP' || a.type === 'OVA' || a.type === 'ONA' ? 0 : 1
	}

	var title = a.title || p.title || null
	if (title) {
		title = title.replace(/\s+$/, '')
	}

	var hasGroupTag = /^\s*\[/.test(basename)
	var isAnimeStyle = hasGroupTag
		|| (episode != null && !(p.episodes && p.episodes.length))
		|| a.type != null

	return {
		title: title,
		season: season,
		episode: episode,
		year: year,
		type: a.type || null,
		group: a.group || p.group || null,
		isAnimeStyle: isAnimeStyle,
		resolution: p.resolution || null,
		codec: p.codec || null,
		audio: p.audio || null,
		audioChannels: p.audioChannels || null,
		source: a.source || p.source || null,
		languages: p.languages || null,
	}
}

async function searchKitsu(name) {
	var cacheKey = 'kitsu:search:' + name.toLowerCase().trim()
	var cached = getCached(cacheKey)
	if (cached !== undefined) return cached

	try {
		var url = KITSU_API + '/anime?filter[text]=' + encodeURIComponent(name)
			+ '&page[limit]=5&fields[anime]=canonicalTitle,titles,slug,subtype,episodeCount,startDate'

		var resp = await fetch(url, {
			headers: { 'Accept': 'application/vnd.api+json' },
			timeout: 10000
		})

		if (!resp.ok) return setCache(cacheKey, null)

		var data = await resp.json()
		if (!data.data || !data.data.length) return setCache(cacheKey, null)

		var normalizedSearch = name.toLowerCase().replace(/[^a-z0-9]+/g, '')
		var bestMatch = data.data[0]
		var bestScore = 0

		for (var i = 0; i < data.data.length; i++) {
			var entry = data.data[i]
			var titles = [entry.attributes.canonicalTitle]
				.concat(Object.values(entry.attributes.titles || {}))
				.filter(Boolean)

			for (var j = 0; j < titles.length; j++) {
				var norm = titles[j].toLowerCase().replace(/[^a-z0-9]+/g, '')

				if (norm === normalizedSearch) {
					bestMatch = entry
					bestScore = 100
					break
				}

				if (norm.includes(normalizedSearch) || normalizedSearch.includes(norm)) {
					var score = Math.min(normalizedSearch.length, norm.length) /
						Math.max(normalizedSearch.length, norm.length) * 80
					if (score > bestScore) {
						bestMatch = entry
						bestScore = score
					}
				}
			}
			if (bestScore === 100) break
		}

		var titles = bestMatch.attributes.titles || {}
		var enTitle = titles.en || titles.en_us || null

		var result = {
			kitsuId: bestMatch.id,
			title: bestMatch.attributes.canonicalTitle,
			enTitle: enTitle,
			type: bestMatch.attributes.subtype === 'movie' ? 'movie' : 'series',
			episodeCount: bestMatch.attributes.episodeCount,
		}

		return setCache(cacheKey, result)
	} catch (e) {
		console.error('Kitsu search error:', e.message)
		return setCache(cacheKey, null)
	}
}

// Fetches IMDB mapping from the Kitsu Stremio addon (TheBeastLT).
// Returns { imdb_id, episodes: { <kitsuEp>: { imdbSeason, imdbEpisode } } } or null.
async function getKitsuImdbMapping(kitsuId) {
	var cacheKey = 'kitsu:addon:' + kitsuId
	var cached = getCached(cacheKey)
	if (cached !== undefined) return cached

	try {
		var url = KITSU_ADDON_API + '/meta/series/kitsu:' + kitsuId + '.json'
		var resp = await fetch(url, { timeout: 10000 })
		if (!resp.ok) return setCache(cacheKey, null)

		var data = await resp.json()
		if (!data || !data.meta) return setCache(cacheKey, null)

		var meta = data.meta
		var imdbId = meta.imdb_id || null
		var episodes = {}

		if (meta.videos) {
			meta.videos.forEach(function(v) {
				var kitsuEp = v.episode
				if (kitsuEp == null) return
				episodes[kitsuEp] = {
					imdbSeason: v.imdbSeason != null ? v.imdbSeason : v.season,
					imdbEpisode: v.imdbEpisode != null ? v.imdbEpisode : v.episode
				}
			})
		}

		var result = {
			imdb_id: imdbId,
			name: meta.name || null,
			episodes: episodes
		}

		return setCache(cacheKey, result)
	} catch (e) {
		console.error('Kitsu addon mapping error:', e.message)
		return setCache(cacheKey, null)
	}
}

async function resolveAnime(filepath) {
	var parsed = parseFilename(filepath)
	if (!parsed.title) return null

	var kitsuResult = await searchKitsu(parsed.title)
	if (!kitsuResult) return null

	var mapping = await getKitsuImdbMapping(kitsuResult.kitsuId)

	var imdbId = mapping && mapping.imdb_id || null
	var season = parsed.season
	var episode = parsed.episode

	if (mapping && mapping.episodes && episode != null) {
		var epMapping = mapping.episodes[episode]
		if (epMapping) {
			season = epMapping.imdbSeason
			episode = epMapping.imdbEpisode
		}
	}

	return {
		kitsu_id: kitsuResult.kitsuId,
		imdb_id: imdbId,
		name: (mapping && mapping.name) || kitsuResult.enTitle || kitsuResult.title || parsed.title,
		type: kitsuResult.type || 'series',
		season: season,
		episode: episode,
		episodeCount: kitsuResult.episodeCount
	}
}

module.exports = {
	parseFilename: parseFilename,
	searchKitsu: searchKitsu,
	getKitsuImdbMapping: getKitsuImdbMapping,
	resolveAnime: resolveAnime
}
