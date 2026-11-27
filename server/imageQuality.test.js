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

  it('#analyse() runs the analysis script and keeps failing images with reasons', function (done) {
    const iq = new ImageQualityManager(root)
    // stand-in analysis script that follows the JSON-lines contract
    iq.analysisScript = path.join(root, 'fake_analysis.py')
    fs.writeFileSync(iq.analysisScript, [
      'import json, sys',
      'print(json.dumps({"type": "progress", "done": 1, "total": 2}))',
      'print(json.dumps({"type": "image", "file": "a.jpg", "ok": True, "reasons": []}))',
      'print(json.dumps({"type": "image", "file": "b.JPG", "ok": False, "reasons": ["Blurry"]}))',
      'print(json.dumps({"type": "done"}))'
    ].join('\n'))
    iq.setStatusCallback((status) => {
      if (status.running) return
      const { results } = iq.getResults()
      assert.equal(status.error, null)
      assert.equal(results.length, 2)
      assert.deepEqual(results.filter(r => !r.ok).map(r => [r.file, r.reasons, r.url]),
        [['b.JPG', ['Blurry'], '/media/survey1/b.JPG']])
      done()
    })
    iq.analyse('survey1', { blurVariance: 40, expLow: '' }, (err) => {
      assert.equal(err, null)
      iq.analyse('survey1', {}, (err2) => assert.ok(err2)) // only one at a time
    })
  })

  it('#analyse() rejects invalid folders', function (done) {
    const iq = new ImageQualityManager(root)
    iq.analyse('../outside', {}, (err) => {
      assert.ok(err)
      assert.equal(iq.getStatus().running, false)
      done()
    })
  })

  it('#getDefaultThresholds() reads the thresholds from the analysis script', function (done) {
    const iq = new ImageQualityManager(root)
    iq.analysisScript = path.join(root, 'fake_defaults.py')
    fs.writeFileSync(iq.analysisScript,
      'import json\nprint(json.dumps({"type": "defaults", "thresholds": {"expLow": 70, "blurVariance": 40}}))\n')
    iq.getDefaultThresholds((err, thresholds) => {
      assert.equal(err, null)
      assert.deepEqual(thresholds, { expLow: 70, blurVariance: 40 })
      done()
    })
  })
})
