const fetch = require('node-fetch')
const consts = require('./consts')
const animeResolver = require('./animeResolver')

function fetchCinemetaMeta(imdbId, type, genericMeta) {
	return fetch(consts.CINEMETA_URL + '/meta/' + type + '/' + imdbId + '.json')
	.then(function(resp) { return resp.json() })
	.then(function(resp) {
		if (!(resp && resp.meta)) throw 'no meta found'
		var interestingFields = [
			'imdb_id', 'name', 'genre', 'director', 'cast', 'poster', 'description',
			'trailers', 'background', 'logo', 'imdbRating', 'runtime', 'genres', 'releaseInfo'
		]
		Object.keys(resp.meta).forEach(function(key) {
			if (!interestingFields.includes(key)) delete resp.meta[key]
		})
		Object.assign(resp.meta, {
			id: genericMeta.id,
			type: genericMeta.type,
		})
		return resp.meta
	})
}

function mapEntryToMeta(entry) {

	const imdbIdFile = entry.files.find(function(f) { return f.imdb_id })
	const kitsuIdFile = entry.files.find(function(f) { return f.kitsu_id })
	const biggestFileWithName = entry.files.sort(function(a, b) { return b.length - a.length })
		.find(function(f) { return f.parsedName })

	const genericMeta = {
		id: entry.itemId,
		type: 'other',
		name: (biggestFileWithName && biggestFileWithName.parsedName) || entry.name,
		showAsVideos: true,
	}

	if (imdbIdFile) {
		genericMeta.poster = consts.METAHUB_URL + '/poster/medium/' + imdbIdFile.imdb_id + '/img'
		genericMeta.background = consts.METAHUB_URL + '/background/medium/' + imdbIdFile.imdb_id + '/img'
		genericMeta.logo = consts.METAHUB_URL + '/logo/medium/' + imdbIdFile.imdb_id + '/img'

		return fetchCinemetaMeta(imdbIdFile.imdb_id, imdbIdFile.type, genericMeta)
		.catch(function(err) {
			console.log('local-addon cinemeta fallback', imdbIdFile.imdb_id, err)
			return genericMeta
		})
	}

	if (kitsuIdFile) {
		return animeResolver.getKitsuImdbMapping(kitsuIdFile.kitsu_id)
		.then(function(mapping) {
			if (!mapping || !mapping.imdb_id) return genericMeta
			var type = kitsuIdFile.type || 'series'
			return fetchCinemetaMeta(mapping.imdb_id, type, genericMeta)
		})
		.catch(function(err) {
			console.log('local-addon cinemeta kitsu fallback', kitsuIdFile.kitsu_id, err)
			return genericMeta
		})
	}

	return Promise.resolve(genericMeta)
}

module.exports = mapEntryToMeta
