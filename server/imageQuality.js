const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const appRoot = require('app-root-path')
const logpaths = require('./paths.js')

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.dng']
const MAX_FOLDER_DEPTH = 4

// Finds image folders/files inside the Rpanion media directory for the
// Image Quality page. All user input is treated as a path relative to the
// media directory and may not escape it.
class ImageQualityManager {
  constructor (mediaRoot = logpaths.mediaDir) {
    this.mediaRoot = mediaRoot
    // Adapter around the OSMAutoDrone image_analysis pipeline (git submodule
    // in python/image_analysis). Takes the folder as first argument and prints
    // JSON lines (see the contract at the top of python/iqa_rpanion.py)
    this.analysisScript = path.join(appRoot.toString(), 'python', 'iqa_rpanion.py')
    this.defaultThresholds = null
    this.proc = null
    this.statusCallback = null
    this.status = this.idleStatus()
    this.results = []
  }

  idleStatus () {
    return { running: false, folder: null, done: 0, total: 0, currentFile: null, error: null, startedAt: null, finishedAt: null }
  }

  // Folder name (relative to the media dir) -> absolute path, or null if invalid
  resolveFolder (rel) {
    const input = String(rel ?? '').trim().replace(/^[/\\]+/, '')
    if (input.includes('\0') || input.split(/[/\\]/).includes('..')) {
      return null
    }
    const target = path.resolve(this.mediaRoot, input)
    const relative = path.relative(this.mediaRoot, target)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      return null
    }
    return target
  }

  isImage (name) {
    return !name.startsWith('.') && IMAGE_EXTENSIONS.includes(path.extname(name).toLowerCase())
  }

  // Folders in the media dir that contain images, newest first (used as
  // suggestions in the folder name box). Symlinks are followed so a mounted
  // SSD linked into the media dir shows up too.
  listFolders () {
    const folders = []
    const walk = (dir, depth) => {
      let entries
      try {
        entries = fs.readdirSync(dir)
      } catch {
        return
      }
      let count = 0
      let newest = 0
      for (const name of entries) {
        if (name.startsWith('.')) continue
        let stat
        try {
          stat = fs.statSync(path.join(dir, name))
        } catch {
          continue
        }
        if (stat.isDirectory()) {
          if (depth < MAX_FOLDER_DEPTH) walk(path.join(dir, name), depth + 1)
        } else if (this.isImage(name)) {
          count++
          newest = Math.max(newest, stat.mtimeMs)
        }
      }
      if (count > 0) {
        folders.push({ folder: path.relative(this.mediaRoot, dir), images: count, modified: new Date(newest).toISOString() })
      }
    }
    walk(this.mediaRoot, 0)
    return folders.sort((a, b) => b.modified.localeCompare(a.modified))
  }

  // callback(err, { folder, images: [{ name, size, modified, url }] })
  listImages (folder, callback) {
    const absFolder = this.resolveFolder(folder)
    if (!absFolder) {
      return callback(new Error('Invalid folder name'))
    }
    fs.readdir(absFolder, (err, entries) => {
      if (err) {
        return callback(new Error(err.code === 'ENOENT' ? 'Folder not found in the media directory' : 'Cannot read folder: ' + err.message))
      }
      const rel = path.relative(this.mediaRoot, absFolder)
      const images = []
      for (const name of entries.sort()) {
        if (!this.isImage(name)) continue
        try {
          const stat = fs.statSync(path.join(absFolder, name))
          if (!stat.isFile()) continue
          images.push({
            name,
            size: Math.round(stat.size / 1024),
            modified: stat.mtime.toISOString(),
            // served by the existing app.use('/media', express.static(MEDIA_ROOT))
            url: '/media/' + [...rel.split(path.sep).filter(Boolean), name].map(encodeURIComponent).join('/')
          })
        } catch {
          // file vanished between readdir and stat - skip it
        }
      }
      return callback(null, { folder: rel, path: absFolder, images })
    })
  }

  setStatusCallback (cb) {
    this.statusCallback = cb
  }

  notify () {
    if (this.statusCallback) this.statusCallback(this.getStatus())
  }

  getStatus () {
    return { ...this.status }
  }

  // Latest analysis: { status, results: [{ file, ok, reasons, metrics, url }] }
  getResults () {
    return { status: this.getStatus(), results: this.results }
  }

  // Thresholds used by image_analysis when none are given (for the page's
  // placeholders). callback(err, { expLow, expHigh, blurVariance, ... })
  getDefaultThresholds (callback) {
    if (this.defaultThresholds) {
      return callback(null, this.defaultThresholds)
    }
    let out = ''
    const proc = spawn(logpaths.getPythonPath(), [this.analysisScript, '--print-defaults'])
    proc.stdout.on('data', (data) => { out += data.toString() })
    proc.on('error', (err) => callback(err))
    proc.on('close', () => {
      for (const line of out.split('\n')) {
        try {
          const msg = JSON.parse(line)
          if (msg.type === 'defaults') {
            this.defaultThresholds = msg.thresholds
            return callback(null, msg.thresholds)
          }
          if (msg.type === 'error') {
            return callback(new Error(msg.message))
          }
        } catch {
          // not JSON - ignore
        }
      }
      return callback(new Error('Could not read the image_analysis thresholds'))
    })
  }

  // options: thresholds overriding the image_analysis defaults (blank = default)
  //   { expLow, expHigh, blurVariance, noiseSigma, satLow, satHigh }
  // callback(err) is called once the analysis has started, not when it ends.
  analyse (folder, options, callback) {
    if (this.proc) {
      return callback(new Error('An analysis is already running'))
    }
    const absFolder = this.resolveFolder(folder)
    if (!absFolder) {
      return callback(new Error('Invalid folder name'))
    }
    if (!fs.existsSync(absFolder) || !fs.statSync(absFolder).isDirectory()) {
      return callback(new Error('Folder not found in the media directory'))
    }

    const args = [this.analysisScript, absFolder]
    const numeric = {
      expLow: '--exp-low',
      expHigh: '--exp-high',
      blurVariance: '--blur-variance',
      noiseSigma: '--noise-sigma',
      satLow: '--sat-low',
      satHigh: '--sat-high'
    }
    for (const [key, flag] of Object.entries(numeric)) {
      if (options[key] !== undefined && options[key] !== null && options[key] !== '') {
        args.push(`${flag}=${Number(options[key])}`)
      }
    }

    const rel = path.relative(this.mediaRoot, absFolder)
    this.status = { ...this.idleStatus(), running: true, folder: rel, startedAt: new Date().toISOString() }
    this.results = []

    const proc = spawn(logpaths.getPythonPath(), args)
    this.proc = proc
    let buffer = ''
    let stderr = ''
    proc.stdout.on('data', (data) => {
      buffer += data.toString()
      let idx
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (line) this.handleLine(line, rel)
      }
    })
    proc.stderr.on('data', (data) => {
      stderr = (stderr + data.toString()).slice(-2000)
    })
    proc.on('error', (err) => {
      this.status.error = 'Could not run the analysis: ' + err.message
    })
    proc.on('close', (code, signal) => {
      if (buffer.trim()) this.handleLine(buffer.trim(), rel)
      this.proc = null
      this.status.running = false
      this.status.currentFile = null
      this.status.finishedAt = new Date().toISOString()
      if (signal) {
        this.status.error = 'Analysis cancelled'
      } else if (code !== 0 && !this.status.error) {
        this.status.error = 'Analysis failed' + (stderr ? ': ' + stderr.trim().split('\n').pop() : '')
      }
      console.log('Image quality analysis finished:', this.status)
      this.notify()
    })

    console.log('Started image quality analysis of ' + absFolder)
    this.notify()
    return callback(null)
  }

  handleLine (line, rel) {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      console.log('imagequality: ' + line)
      return
    }
    if (msg.type === 'progress') {
      this.status.done = msg.done
      this.status.total = msg.total
      this.status.currentFile = msg.file || null
      this.notify()
    } else if (msg.type === 'image') {
      this.results.push({
        file: msg.file,
        ok: !!msg.ok,
        reasons: Array.isArray(msg.reasons) ? msg.reasons : [],
        metrics: msg.metrics || null,
        url: '/media/' + [...rel.split(path.sep).filter(Boolean), ...String(msg.file).split(/[/\\]/)].map(encodeURIComponent).join('/')
      })
    } else if (msg.type === 'error') {
      this.status.error = msg.message
    }
  }

  cancel () {
    if (this.proc) {
      this.proc.kill('SIGTERM')
      return true
    }
    return false
  }
}

module.exports = ImageQualityManager
