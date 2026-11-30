// Fil de messages entre l'animatrice et les invités (partagé entre l'app et la page invités).
// Accessible : liste de messages, annonce de chaque message reçu, Entrée pour envoyer
// (Maj + Entrée pour aller à la ligne).
/* exported ChatUI */

class ChatUI {
  /**
   * @param {object} o
   * @param {HTMLElement} o.list   <ol> des messages
   * @param {HTMLTextAreaElement} o.input
   * @param {HTMLButtonElement} o.sendBtn
   * @param {HTMLButtonElement} [o.diagBtn]
   * @param {(msg: string, urgent?: boolean) => void} o.announce
   * @param {() => any} o.getMesh
   * @param {() => Promise<string>} [o.getDiagnostic]
   */
  constructor(o) {
    Object.assign(this, o);
    this.seen = new Set();
    this.sendBtn.addEventListener('click', () => this.send());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(); }
    });
    if (this.diagBtn && this.getDiagnostic) {
      this.diagBtn.addEventListener('click', async () => {
        const text = await this.getDiagnostic();
        const mesh = this.getMesh();
        if (mesh && mesh.sendChat('Diagnostic de connexion :\n' + text)) this.announce('Diagnostic envoyé dans les messages.');
        else this.announce("Impossible d'envoyer : vous n'êtes pas connecté.", true);
      });
    }
  }

  send() {
    const mesh = this.getMesh();
    const text = this.input.value.trim();
    if (!text) { this.input.focus(); return; }
    if (mesh && mesh.sendChat(text)) {
      this.input.value = '';
      this.input.focus();
    } else {
      this.announce("Message non envoyé : vous n'êtes pas connecté.", true);
    }
  }

  clear() {
    this.list.textContent = '';
    this.seen.clear();
    this.updateEmpty();
  }

  updateEmpty() {
    if (this.empty) this.empty.hidden = this.list.children.length > 0;
  }

  add(message, { mine, quiet } = {}) {
    const key = `${message.at}-${message.id}-${message.text.length}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const li = document.createElement('li');
    const head = document.createElement('p');
    head.className = 'chat-head';
    const time = new Date(message.at);
    const hh = String(time.getHours()).padStart(2, '0');
    const mm = String(time.getMinutes()).padStart(2, '0');
    const who = mine ? 'Vous' : message.from + (message.role === 'host' ? ' (animatrice)' : '');
    head.textContent = `${who}, ${hh} h ${mm} :`;
    const body = document.createElement('p');
    body.className = 'chat-text';
    body.textContent = message.text;
    li.append(head, body);
    this.list.appendChild(li);
    while (this.list.children.length > 100) this.list.firstElementChild.remove();
    this.list.scrollTop = this.list.scrollHeight;
    this.updateEmpty();
    if (!mine && !quiet) {
      const short = message.text.length > 200 ? message.text.slice(0, 200) + '…' : message.text;
      this.announce(`Message de ${message.from} : ${short}`);
    }
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { ChatUI };
