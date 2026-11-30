// Noms des dossiers et des fichiers d'enregistrement.
'use strict';

const PODCAST = 'AContreCliches';

const pad = (n) => String(n).padStart(2, '0');

function dateStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function sessionFolderName(d = new Date()) {
  return `${dateStamp(d)}_${pad(d.getHours())}h${pad(d.getMinutes())}_${PODCAST}`;
}

// Prénom utilisable dans un nom de fichier, sur Mac comme sur Windows.
function safeName(name, fallback = 'Invite') {
  const cleaned = String(name || '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 40);
  return cleaned || fallback;
}

function fileBase(date, name) {
  return `${dateStamp(date)}_${PODCAST}_${name}`;
}

// Garantit un prénom unique dans une séance (deux « Marc » → Marc et Marc-2).
function uniqueName(name, used) {
  let candidate = name;
  let i = 2;
  while (used.has(candidate.toLowerCase())) candidate = `${name}-${i++}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

module.exports = { PODCAST, dateStamp, sessionFolderName, safeName, fileBase, uniqueName };
