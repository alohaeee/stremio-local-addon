const addonSDK = require('stremio-addon-sdk')
const express = require('express')
const http = require('http')
const fs = require('fs')
const path = require('path')

// Variables
let engineUrl = 'http://127.0.0.1:11470'
let addonBaseUrl = 'http://127.0.0.1:1222'

// Internal modules
const manifest = require('./lib/manifest')
const manifestNoCatalogs = require('./lib/manifestNoCatalogs')
const catalogHandler = require('./lib/catalogHandler')
const metaHandler = require('./lib/metaHandler')
const streamHandler = require('./lib/streamHandler')
const subtitlesHandler = require('./lib/subtitlesHandler')
const Storage = require('./lib/storage')
const findFiles = require('./lib/findFiles')
const indexer = require('./lib/indexer')
const mapEntryToMeta = require('./lib/mapEntryToMeta')

const MAX_INDEXED = 10000

// Initiate the storage
const storage = new Storage({
	validateRecord: function(index, entry) {
		fs.accessSync(index, fs.constants.R_OK)
	},
	entryIndexes: ['itemId'],
})
const metaStorage = new Storage()

// Define the addon
function addon(options) {
	options = options || {}
	const addonBuilder = new addonSDK(options.disableCatalogSupport ? manifestNoCatalogs : manifest)

	addonBuilder.defineCatalogHandler(function(args, cb) {
		catalogHandler(storage, metaStorage, args, cb)
	})

	addonBuilder.defineMetaHandler(function(args, cb) {
		metaHandler(storage, metaStorage, engineUrl, args, cb)
	})

	addonBuilder.defineStreamHandler(function(args, cb) {
		streamHandler(storage, args, cb)
	})

	addonBuilder.defineSubtitleHandler(function(args, cb) {
		subtitlesHandler(storage, engineUrl, addonBaseUrl, args, cb)
	})

	return addonBuilder;
}

function runWithLocalFileServing(options) {
	options = options || {}
	var port = options.port || 1222
	var addonBuilder = addon(options)

	var app = express()

	app.get('/local-sub/:id', function(req, res) {
		var filePath
		try {
			filePath = Buffer.from(req.params.id, 'base64url').toString('utf8')
		} catch (e) {
			return res.status(400).end()
		}
		if (!fs.existsSync(filePath)) return res.status(404).end()

		res.setHeader('Access-Control-Allow-Origin', '*')
		res.setHeader('Content-Type', 'text/vtt; charset=utf-8')

		var ext = path.extname(filePath).toLowerCase()
		var raw = fs.readFileSync(filePath)
		var text = decodeSubtitleBuffer(raw)

		if (ext === '.ass' || ext === '.ssa') {
			res.end(assToVtt(text))
		} else if (ext === '.srt') {
			res.end(srtToVtt(text))
		} else if (ext === '.vtt') {
			res.end(text)
		} else {
			res.end(text)
		}
	})

	app.use('/', addonBuilder.getRouter())

	function decodeSubtitleBuffer(buf) {
		var str
		if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
			str = buf.toString('utf8')
		} else if (buf[0] === 0xFF && buf[1] === 0xFE) {
			str = buf.toString('utf16le')
		} else if (buf[0] === 0xFE && buf[1] === 0xFF) {
			var swapped = Buffer.alloc(buf.length)
			for (var i = 0; i < buf.length - 1; i += 2) {
				swapped[i] = buf[i + 1]
				swapped[i + 1] = buf[i]
			}
			str = swapped.toString('utf16le')
		} else {
			str = buf.toString('utf8')
		}
		return str.replace(/^\uFEFF/, '')
	}

	function srtToVtt(text) {
		var vtt = 'WEBVTT\n\n'
		vtt += text
			.replace(/\r\n/g, '\n')
			.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
		return vtt
	}

	function assToVtt(text) {
		var lines = text.replace(/\r\n/g, '\n').split('\n')
		var vtt = 'WEBVTT\n\n'
		var inEvents = false
		var formatFields = null
		var startIdx = -1, endIdx = -1, textIdx = -1
		var cueNum = 0

		for (var i = 0; i < lines.length; i++) {
			var line = lines[i].trim()

			if (line === '[Events]') { inEvents = true; continue }
			if (line.startsWith('[') && line.endsWith(']') && inEvents) break

			if (inEvents && line.startsWith('Format:')) {
				formatFields = line.substring(7).split(',').map(function(f) { return f.trim().toLowerCase() })
				startIdx = formatFields.indexOf('start')
				endIdx = formatFields.indexOf('end')
				textIdx = formatFields.indexOf('text')
				continue
			}

			if (inEvents && line.startsWith('Dialogue:') && formatFields) {
				var rest = line.substring(9)
				var parts = rest.split(',')
				if (parts.length <= textIdx) continue

				var rawText = parts.slice(textIdx).join(',')
				var start = assTimeToVtt(parts[startIdx] ? parts[startIdx].trim() : '')
				var end = assTimeToVtt(parts[endIdx] ? parts[endIdx].trim() : '')
				if (!start || !end) continue

				var cleaned = rawText
					.replace(/\{[^}]*\}/g, '')
					.replace(/\\N/g, '\n')
					.replace(/\\n/g, '\n')
					.replace(/\\h/g, ' ')
					.trim()

				if (!cleaned) continue
				cueNum++
				vtt += cueNum + '\n' + start + ' --> ' + end + '\n' + cleaned + '\n\n'
			}
		}

		return vtt
	}

	function assTimeToVtt(t) {
		var m = t.match(/^(\d+):(\d{2}):(\d{2})\.(\d{2})$/)
		if (!m) return null
		var h = m[1].padStart(2, '0')
		return h + ':' + m[2] + ':' + m[3] + '.' + m[4] + '0'
	}

	var server = http.createServer(app)
	server.listen(port, function() {
		addonBaseUrl = 'http://127.0.0.1:' + server.address().port
		var url = addonBaseUrl + '/manifest.json'
		console.log('HTTP addon accessible at:', url)
	})

	return server
}

// Exported methods
function setEngineUrl(url) {
	engineUrl = url
}

function logError(err) {
	console.log('Error:', err);
}

function startIndexing(fPath) {
	Promise.all([
		metaStorage.load(fPath+'Meta').catch(logError),
		storage.load(fPath).catch(logError)
	])
	.then(function(err) {
		findFiles().on('file', onDiscoveredFile)
	})
}

// Internal methods
function onDiscoveredFile(fPath) {
	if (storage.indexes.primaryKey.has(fPath)) {
		return
	}

	if (storage.indexes.primaryKey.size >= MAX_INDEXED) {
		return
	}

	indexer.indexFile(fPath, function(err, entry) {
		if (err) {
			indexLog(fPath, 'indexing error: '+(err.message || err))
			return
		}

		if (entry) {
			storage.saveEntry(fPath, entry, function(err) {
				if (err) console.log(err)
				else if(entry.itemId) indexLog(fPath, 'is now indexed: '+entry.itemId)
			})
			if(entry.files && entry.files.length > 0 && entry.itemId) {
				mapEntryToMeta(entry)
				.then(function(meta) {
					metaStorage.saveEntry(meta.id, meta, function() {});
				})
				.catch(()=>{})
			}
		}
	})
}

function indexLog(fPath, status) {
	console.log('-> '+fPath+': '+status)
}

module.exports = { addon, runWithLocalFileServing, setEngineUrl, startIndexing }
