// Réglages de l'app, enregistrés dans le dossier de données de l'utilisateur.
// Les jetons et la clé de l'animatrice sont chiffrés avec le trousseau du système quand c'est possible.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SECRET_FIELDS = ['apiToken', 'turnApiToken', 'hostKey', 'turnUrl', 'staticPass', 'ytClientSecret', 'ytRefresh'];

class Config {
  constructor(app, safeStorage) {
    this.file = path.join(app.getPath('userData'), 'reglages.json');
    this.safeStorage = safeStorage;
    this.defaultDir = path.join(app.getPath('documents'), 'A contre cliches - Enregistrements');
    this.data = {};
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { this.data = {}; }
  }

  canEncrypt() {
    try { return this.safeStorage && this.safeStorage.isEncryptionAvailable(); } catch (e) { return false; }
  }

  getSecret(field) {
    const v = this.data[field];
    if (!v) return '';
    if (typeof v === 'object' && v.enc) {
      try { return this.safeStorage.decryptString(Buffer.from(v.enc, 'base64')); } catch (e) { return ''; }
    }
    return typeof v === 'object' ? v.plain || '' : String(v);
  }

  setSecret(field, value) {
    if (!value) { delete this.data[field]; return; }
    this.data[field] = this.canEncrypt()
      ? { enc: this.safeStorage.encryptString(value).toString('base64') }
      : { plain: value };
  }

  get(field, fallback) {
    if (SECRET_FIELDS.includes(field)) return this.getSecret(field) || fallback;
    return this.data[field] === undefined ? fallback : this.data[field];
  }

  set(values) {
    for (const [k, v] of Object.entries(values)) {
      if (SECRET_FIELDS.includes(k)) this.setSecret(k, v);
      else if (v === undefined || v === null) delete this.data[k];
      else this.data[k] = v;
    }
    this.save();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }

  // Ce que la fenêtre a le droit de connaître (jamais les jetons Cloudflare).
  publicView() {
    return {
      configured: !!(this.data.workerUrl && this.getSecret('hostKey')),
      workerUrl: this.data.workerUrl || '',
      accountId: this.data.accountId || '',
      turnKeyId: this.data.turnKeyId || '',
      hasTokens: !!this.getSecret('apiToken'),
      hasTurn: !!(this.data.turnKeyId && this.getSecret('turnApiToken')),
      hasStatic: !!(this.data.staticServer && this.data.staticUser && this.getSecret('staticPass')),
      staticServer: this.data.staticServer || '',
      staticUser: this.data.staticUser || '',
      roomId: this.data.roomId || '',
      hostName: this.data.hostName || 'Justine',
      recordingsDir: this.data.recordingsDir || this.defaultDir,
      volume: this.data.volume === undefined ? 80 : this.data.volume,
      micId: this.data.micId || '',
      outputId: this.data.outputId || '',
      camId: this.data.camId === undefined ? '' : this.data.camId,
      theme: ['system', 'light', 'dark'].includes(this.data.theme) ? this.data.theme : 'system',
      post: this.data.post && typeof this.data.post === 'object' ? this.data.post : {},
      notesSeen: this.data.notesSeen || '',
      autoLock: !!this.data.autoLock,
    };
  }
}

module.exports = { Config };
