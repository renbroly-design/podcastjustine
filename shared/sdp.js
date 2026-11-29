// Réglages de qualité audio pour WebRTC (partagé entre la page invités et l'app).
// Les paramètres Opus placés dans notre SDP indiquent à l'interlocuteur
// comment encoder le son qu'il nous envoie : pleine bande, débit élevé,
// pas de coupure dans les silences (DTX désactivé).

const OPUS_PARAMS = {
  minptime: '10',
  useinbandfec: '1',
  usedtx: '0',
  stereo: '0',
  'sprop-stereo': '0',
  maxaveragebitrate: '256000',
  maxplaybackrate: '48000',
  'sprop-maxcapturerate': '48000',
};

function tuneOpusSdp(sdp) {
  if (typeof sdp !== 'string') return sdp;
  const rtpmap = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i);
  if (!rtpmap) return sdp;
  const pt = rtpmap[1];
  const fmtpRe = new RegExp('a=fmtp:' + pt + ' ([^\\r\\n]*)');
  const existing = sdp.match(fmtpRe);
  const merged = {};
  if (existing) {
    for (const part of existing[1].split(';')) {
      const [k, v] = part.split('=');
      if (k && k.trim()) merged[k.trim()] = (v || '').trim();
    }
  }
  Object.assign(merged, OPUS_PARAMS);
  const line = 'a=fmtp:' + pt + ' ' + Object.entries(merged).map(([k, v]) => k + '=' + v).join(';');
  if (existing) return sdp.replace(fmtpRe, line);
  return sdp.replace(rtpmap[0], rtpmap[0] + '\r\n' + line);
}

if (typeof module !== 'undefined' && module.exports) module.exports = { tuneOpusSdp, OPUS_PARAMS };
