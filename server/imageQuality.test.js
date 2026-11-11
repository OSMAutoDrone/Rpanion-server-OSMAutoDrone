const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const ImageQualityManager = require('./imageQuality')

describe('Image Quality Functions', function () {
  let root

  before(function () {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'rpanion-iq-'))
    fs.mkdirSync(path.join(root, 'survey1', 'sub'), { recursive: true })
    fs.writeFileSync(path.join(root, 'survey1', 'a.jpg'), 'x')
    fs.writeFileSync(path.join(root, 'survey1', 'b.JPG'), 'x')
    fs.writeFileSync(path.join(root, 'survey1', 'notes.txt'), 'x')
    fs.writeFileSync(path.join(root, 'survey1', 'sub', 'c.png'), 'x')
    fs.mkdirSync(path.join(root, 'videos'))
    fs.writeFileSync(path.join(root, 'videos', 'v.mp4'), 'x')
  })

  after(function () {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('#resolveFolder() keeps paths inside the media folder', function () {
    const iq = new ImageQualityManager(root)
    assert.equal(iq.resolveFolder(''), root)
    assert.equal(iq.resolveFolder('survey1'), path.join(root, 'survey1'))
    assert.equal(iq.resolveFolder('/survey1'), path.join(root, 'survey1'))
    assert.equal(iq.resolveFolder('../etc'), null)
    assert.equal(iq.resolveFolder('survey1/../../etc'), null)
    assert.equal(iq.resolveFolder('bad\0name'), null)
  })

  it('#listFolders() lists only folders containing images', function () {
    const iq = new ImageQualityManager(root)
    const byName = Object.fromEntries(iq.listFolders().map(f => [f.folder, f.images]))
    assert.deepEqual(byName, { survey1: 2, [path.join('survey1', 'sub')]: 1 })
  })

  it('#listImages() returns the images in a folder', function (done) {
    const iq = new ImageQualityManager(root)
    iq.listImages('survey1', (err, res) => {
      assert.equal(err, null)
      assert.equal(res.folder, 'survey1')
      assert.deepEqual(res.images.map(i => i.name), ['a.jpg', 'b.JPG'])
      assert.equal(res.images[0].url, '/media/survey1/a.jpg')
      done()
    })
  })

  it('#listImages() rejects missing or invalid folders', function (done) {
    const iq = new ImageQualityManager(root)
    iq.listImages('../outside', (err) => {
      assert.ok(err)
      iq.listImages('doesnotexist', (err2) => {
        assert.ok(err2)
        done()
      })
    })
  })
})
