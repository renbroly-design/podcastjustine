// Emplacement de FFmpeg (dans l'app installée, il est hors de l'archive asar).
'use strict';
const path = require('node:path');

function ffmpegPath() {
  let p = process.env.FFMPEG_BIN || require('ffmpeg-static');
  if (p) p = p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  return p;
}

module.exports = { ffmpegPath };
