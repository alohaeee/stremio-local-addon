const consts = require('./consts')

const pkg = require('../package')

module.exports = {
	id: 'org.stremio.local',
	version: pkg.version,
	description: pkg.description,

	name: 'Local Files',

	resources: [
		'catalog',
		{ name: 'meta', types: ['other'], idPrefixes: [consts.PREFIX_LOCAL, consts.PREFIX_BT] },
		{ name: 'stream', types: ['movie', 'series'], idPrefixes: [consts.PREFIX_IMDB, consts.PREFIX_KITSU] },
		{ name: 'subtitles', types: ['movie', 'series'], idPrefixes: [consts.PREFIX_IMDB, consts.PREFIX_KITSU] },
	],
	types: ['movie', 'series', 'other'],

	catalogs: [
		{ type: 'other', id: 'local' },
	]
}
