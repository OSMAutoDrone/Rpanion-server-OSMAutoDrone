import Button from 'react-bootstrap/Button';
import Form from 'react-bootstrap/Form';
import Table from 'react-bootstrap/Table';
import React from 'react'

import basePage from './basePage.jsx';

import './css/styles.css';

class ImageQualityPage extends basePage {
  constructor (props) {
    super(props)
    this.state = {
      ...this.state,
      mediaRoot: '',
      folders: [],      // suggestions: folders in the media dir that contain images
      folderName: '',   // what the user typed
      checkedFolder: null,
      images: null      // null = not checked yet, [] = checked, no images
    }
  }

  componentDidMount () {
    fetch('/api/imagequality/folders', { headers: { Authorization: `Bearer ${this.state.token}` } })
      .then(response => response.json())
      .then(data => { this.setState({ mediaRoot: data.mediaRoot || '', folders: data.folders || [] }); this.loadDone() })
      .catch(() => this.loadDone())
  }

  renderTitle () {
    return 'Image Quality';
  }

  handleFolderChange = (event) => {
    this.setState({ folderName: event.target.value })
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

  renderImageRows () {
    return this.state.images.map((img) => (
      <tr key={img.name}>
        <td><a href={img.url} target="_blank" rel="noreferrer">{img.name}</a></td>
        <td>{img.size} KB</td>
        <td>{new Date(img.modified).toLocaleString()}</td>
      </tr>
    ))
  }

  renderResults () {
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
        <div style={{ maxHeight: '400px', overflowY: 'auto' }}>
          <Table striped bordered hover size="sm">
            <thead>
              <tr><th>File Name</th><th>Size</th><th>Modified</th></tr>
            </thead>
            <tbody>
              {this.renderImageRows()}
            </tbody>
          </Table>
        </div>
      </div>
    )
  }

  renderContent () {
    return (
      <div style={{ width: 600 }}>
        <p><i>Check the images in a folder of the media directory</i></p>
        <p>Media directory: <code>{this.state.mediaRoot}</code></p>
        <Form onSubmit={this.handleCheckFolder}>
          <div className="form-group row" style={{ marginBottom: '5px' }}>
            <label className="col-sm-4 col-form-label">Folder name</label>
            <div className="col-sm-5">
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
              <Button type="submit">Check folder</Button>
            </div>
          </div>
        </Form>
        {this.renderResults()}
      </div>
    );
  }
}

export default ImageQualityPage;
