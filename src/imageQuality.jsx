import Button from 'react-bootstrap/Button';
import Form from 'react-bootstrap/Form';
import Table from 'react-bootstrap/Table';
import ProgressBar from 'react-bootstrap/ProgressBar';
import Accordion from 'react-bootstrap/Accordion';
import React from 'react'

import basePage from './basePage.jsx';

import './css/styles.css';

// Thresholds of the image_analysis pipeline. Blank = use its default
// (fetched from the server and shown as the placeholder).
const THRESHOLDS = [
  { name: 'expLow', label: 'Min. mean luminance (0-255)', min: 0, max: 255 },
  { name: 'expHigh', label: 'Max. mean luminance (0-255)', min: 0, max: 255 },
  { name: 'blurVariance', label: 'Min. Laplacian variance (blur)', min: 0, max: 1000000 },
  { name: 'noiseSigma', label: 'Max. noise sigma (grey levels)', min: 0, max: 255 },
  { name: 'satLow', label: 'Min. mean chroma (saturation)', min: 0, max: 200 },
  { name: 'satHigh', label: 'Max. mean chroma (saturation)', min: 0, max: 200 }
]

class ImageQualityPage extends basePage {
  constructor (props, useSocketIO = true) {
    super(props, useSocketIO)
    this.state = {
      ...this.state,
      mediaRoot: '',
      folders: [],      // suggestions: folders in the media dir that contain images
      folderName: '',   // what the user typed
      checkedFolder: null,
      images: null,     // null = not checked yet, [] = checked, no images
      settings: Object.fromEntries(THRESHOLDS.map(t => [t.name, ''])),
      defaults: {},     // image_analysis default thresholds
      analysis: { running: false, folder: null, done: 0, total: 0, error: null, finishedAt: null },
      results: []
    }

    // live progress of the analysis
    this.socket.on('ImageQualityStatus', function (status) {
      if (status.running) {
        this.setState({ analysis: status })
      } else {
        // finished/cancelled: get the full result list from the server
        this.fetchResults()
      }
    }.bind(this))
    this.socket.on('reconnect', function () {
      this.fetchResults()
    }.bind(this))
  }

  componentDidMount () {
    fetch('/api/imagequality/folders', { headers: { Authorization: `Bearer ${this.state.token}` } })
      .then(response => response.json())
      .then(data => { this.setState({ mediaRoot: data.mediaRoot || '', folders: data.folders || [] }); this.loadDone() })
      .catch(() => this.loadDone())
    fetch('/api/imagequality/defaults', { headers: { Authorization: `Bearer ${this.state.token}` } })
      .then(response => response.json())
      .then(data => { if (data.thresholds) this.setState({ defaults: data.thresholds }) })
      .catch(() => {})
    // show the last analysis (or one still running) when coming back to the page
    this.fetchResults()
  }

  fetchResults = () => {
    fetch('/api/imagequality/results', { headers: { Authorization: `Bearer ${this.state.token}` } })
      .then(response => response.json())
      .then(data => {
        if (data.status) {
          this.setState({ analysis: data.status, results: data.results || [] })
        }
      })
      .catch(() => {})
  }

  renderTitle () {
    return 'Image Quality';
  }

  handleFolderChange = (event) => {
    // a different folder invalidates the current image list
    this.setState({ folderName: event.target.value, images: null, checkedFolder: null })
  }

  handleSettingChange = (event) => {
    const { name, value } = event.target
    this.setState({ settings: { ...this.state.settings, [name]: value } })
  }

  handleCheckFolder = (event) => {
    event.preventDefault()
    const folder = this.state.folderName.trim()
    this.setState({ waiting: true })
    fetch('/api/imagequality/images?folder=' + encodeURIComponent(folder), {
      headers: { Authorization: `Bearer ${this.state.token}` }
    })
      .then(async response => {
        const data = await response.json()
        if (!response.ok) {
          this.setState({ waiting: false, error: data.error || 'Could not read folder', images: null, checkedFolder: null })
          return
        }
        this.setState({ waiting: false, images: data.images, checkedFolder: data.folder })
      })
      .catch(error => {
        this.setState({ waiting: false, error: 'Error checking folder: ' + error })
      })
  }

  handleAnalyse = () => {
    const thresholds = {}
    for (const t of THRESHOLDS) {
      const v = String(this.state.settings[t.name]).trim()
      if (v !== '') thresholds[t.name] = Number(v)  // blank = image_analysis default
    }
    fetch('/api/imagequality/analyse', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.state.token}`
      },
      body: JSON.stringify({
        folder: this.state.checkedFolder || '',
        ...thresholds
      })
    })
      .then(async response => {
        const data = await response.json()
        if (!response.ok) {
          this.setState({ error: data.error || 'Could not start the analysis' })
          return
        }
        // re-read the server state rather than trusting this response, in case
        // a short analysis already finished before it arrived
        this.fetchResults()
      })
      .catch(error => this.setState({ error: 'Error starting the analysis: ' + error }))
  }

  handleCancel = () => {
    fetch('/api/imagequality/cancel', { method: 'POST', headers: { Authorization: `Bearer ${this.state.token}` } })
  }

  renderImageRows () {
    return this.state.images.map((img) => (
      <tr key={img.name}>
        <td><a href={img.url} target="_blank" rel="noreferrer">{img.name}</a></td>
        <td>{img.size} KB</td>
        <td>{new Date(img.modified).toLocaleString()}</td>
      </tr>
    ))
  }

  renderFoundImages () {
    if (this.state.images === null) {
      return null
    }
    const folderLabel = this.state.checkedFolder ? this.state.checkedFolder : '(media folder root)'
    if (this.state.images.length === 0) {
      return <p>No images found in <code>{folderLabel}</code>.</p>
    }
    return (
      <div>
        <p>Found <b>{this.state.images.length}</b> image(s) in <code>{folderLabel}</code>.</p>
        <Accordion>
          <Accordion.Item eventKey="0">
            <Accordion.Header>Image list</Accordion.Header>
            <Accordion.Body>
              <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
                <Table striped bordered hover size="sm">
                  <thead>
                    <tr><th>File Name</th><th>Size</th><th>Modified</th></tr>
                  </thead>
                  <tbody>
                    {this.renderImageRows()}
                  </tbody>
                </Table>
              </div>
            </Accordion.Body>
          </Accordion.Item>
          <Accordion.Item eventKey="1">
            <Accordion.Header>Quality level</Accordion.Header>
            <Accordion.Body>
              <p><small className="text-muted">Analysis by <a href="https://github.com/OSMAutoDrone/image_analysis" target="_blank" rel="noreferrer">image_analysis</a> (exposure, blur, noise, saturation). Leave a field blank to use its default.</small></p>
              {THRESHOLDS.map(t => this.renderSettingInput(t))}
            </Accordion.Body>
          </Accordion.Item>
        </Accordion>
        <div style={{ marginTop: '10px', marginBottom: '10px' }}>
          <Button onClick={this.handleAnalyse} disabled={this.state.analysis.running}>Analyse</Button>{' '}
          {this.state.analysis.running && <Button variant="secondary" onClick={this.handleCancel}>Cancel</Button>}
        </div>
      </div>
    )
  }

  renderSettingInput ({ name, label, min, max }) {
    const def = this.state.defaults[name]
    return (
      <div key={name} className="form-group row" style={{ marginBottom: '5px' }}>
        <label className="col-sm-7 col-form-label">{label}</label>
        <div className="col-sm-5">
          <Form.Control type="number" name={name} min={min} max={max} step="any"
            placeholder={def !== undefined ? `default ${def}` : 'default'}
            value={this.state.settings[name]} onChange={this.handleSettingChange} />
        </div>
      </div>
    )
  }

  // estimated time remaining, from the average time per image so far
  renderEta (a) {
    if (!a.startedAt || !a.done || a.done >= a.total) {
      return null
    }
    const elapsed = (Date.now() - new Date(a.startedAt).getTime()) / 1000
    const remaining = Math.max(0, Math.round(elapsed / a.done * (a.total - a.done)))
    const text = remaining >= 60 ? `${Math.floor(remaining / 60)} min ${remaining % 60} s` : `${remaining} s`
    return ` - about ${text} remaining`
  }

  renderAnalysis () {
    const a = this.state.analysis
    if (!a.running && !a.finishedAt) {
      return null
    }
    const folderLabel = a.folder ? a.folder : '(media folder root)'
    if (a.running) {
      const pct = a.total ? Math.round(100 * a.done / a.total) : 0
      return (
        <div>
          <h3>Analysing <code>{folderLabel}</code></h3>
          <ProgressBar striped animated variant="info" now={a.total ? pct : 100}
            label={a.total ? `${pct}%` : 'Starting...'} style={{ height: '28px', fontSize: '1rem' }} />
          <p style={{ marginTop: '5px' }}>
            {a.done} / {a.total} images{this.renderEta(a)}
            {a.currentFile && <><br /><small className="text-muted">Checking {a.currentFile}</small></>}
          </p>
        </div>
      )
    }

    const failed = this.state.results.filter(r => !r.ok)
    return (
      <div>
        <h3>Results for <code>{folderLabel}</code></h3>
        {a.error && <p className="text-danger">{a.error}</p>}
        <p>
          {this.state.results.length} image(s) analysed: <b className="text-success">{this.state.results.length - failed.length} OK</b>,{' '}
          <b className={failed.length ? 'text-danger' : ''}>{failed.length} below the quality level</b>
          {' '}({new Date(a.finishedAt).toLocaleString()})
        </p>
        {failed.length > 0 && (
          <div style={{ maxHeight: '500px', overflowY: 'auto' }}>
            <Table striped bordered hover size="sm">
              <thead>
                <tr><th>File Name</th><th>Reason(s)</th></tr>
              </thead>
              <tbody>
                {failed.map(r => (
                  <tr key={r.file}>
                    <td><a href={r.url} target="_blank" rel="noreferrer">{r.file}</a></td>
                    <td>
                      <ul style={{ marginBottom: 0, paddingLeft: '1.2em' }}>
                        {r.reasons.map((reason, i) => <li key={i}>{reason}</li>)}
                      </ul>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </div>
    )
  }

  renderContent () {
    return (
      <div style={{ width: 700 }}>
        <p><i>Check the quality of the images in a folder of the media directory</i></p>
        <p>Media directory: <code>{this.state.mediaRoot}</code></p>
        <Form onSubmit={this.handleCheckFolder}>
          <div className="form-group row" style={{ marginBottom: '5px' }}>
            <label className="col-sm-3 col-form-label">Folder name</label>
            <div className="col-sm-6">
              <Form.Control
                type="text"
                list="imagequality-folders"
                placeholder="e.g. survey1 (blank = media root)"
                value={this.state.folderName}
                onChange={this.handleFolderChange}
              />
              <datalist id="imagequality-folders">
                {this.state.folders.map(f => (
                  <option key={f.folder} value={f.folder}>{f.images} images</option>
                ))}
              </datalist>
            </div>
            <div className="col-sm-3">
              <Button type="submit">Find images</Button>
            </div>
          </div>
        </Form>
        {this.renderFoundImages()}
        {this.renderAnalysis()}
      </div>
    );
  }
}

export default ImageQualityPage;
