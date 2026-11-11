const fs = require('fs')
const path = require('path')
const logpaths = require('./paths.js')

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.dng']
const MAX_FOLDER_DEPTH = 4

// Finds image folders/files inside the Rpanion media directory for the
// Image Quality page. All user input is treated as a path relative to the
// media directory and may not escape it.
class ImageQualityManager {
  constructor (mediaRoot = logpaths.mediaDir) {
    this.mediaRoot = mediaRoot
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
}

module.exports = ImageQualityManager
