const manifest = require('./manifest')
const manifestNoCatalogs = Object.assign({}, manifest)
manifestNoCatalogs.name += ' (without catalog support)'
manifestNoCatalogs.catalogs = []
manifestNoCatalogs.resources = manifest.resources.filter(function(resource) {
	return resource.name != 'catalog' && resource != 'catalog'
})
module.exports = manifestNoCatalogs
