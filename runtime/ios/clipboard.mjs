import { Auth } from './auth.mjs'

// This private string belongs to one simulated process. Neither persistent
// app storage nor browser clipboard APIs participate in pasteboard access.
export class Clipboard extends Auth {
  clipboard=''
  get clipboardChanges() {return this.foundation.clipboard_count()}
  writeClipboard(text) {this.foundation.run('write_clipboard',{text})}
}
