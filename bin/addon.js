#!/usr/bin/env node

const localAddon = require('..')

localAddon.runWithLocalFileServing({ port: process.env.PORT || 1222 })

localAddon.startIndexing('./localFiles')
