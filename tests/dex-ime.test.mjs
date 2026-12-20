import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// The test Activity owns its text and selection. Its View and
// InputConnection use the same public SDK callbacks as an installed APK.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.text.InputType;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.WindowInsets;
import android.view.inputmethod.*;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.Magnifier;
import android.widget.TextView;

class Probe extends Activity {
    InputMethodManager imm;
    TextView status;
    Editor field;
    Editor createField() { return new Editor(); }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        imm = (InputMethodManager)getSystemService(INPUT_METHOD_SERVICE);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        status = new TextView(this);
        layout.addView(status);
        field = createField();
        layout.addView(field);
        setContentView(layout);
    }
    class Editor extends Button {
        String value = "paper";
        int start = 1, end = 4;
        int opened, reads, commits, closed, lastAction;
        Editor() {
            super(Probe.this);
            setText("Open");
            setAllCaps(false);
            setFocusableInTouchMode(true);
            setOnClickListener(v -> {
                if (requestFocus()) imm.showSoftInput(this, 0);
            });
        }
        public InputConnection onCreateInputConnection(EditorInfo info) {
            opened++;
            info.inputType = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE;
            info.imeOptions = EditorInfo.IME_ACTION_SEARCH | EditorInfo.IME_FLAG_NO_EXTRACT_UI;
            info.initialSelStart = start;
            info.initialSelEnd = end;
            return new BaseInputConnection(this, false) {
                public void closeConnection() {
                    status.setText("closed " + (++closed) + ", action " + lastAction);
                }
                public boolean performEditorAction(int action) {
                    lastAction = action;
                    return action == EditorInfo.IME_ACTION_SEARCH;
                }
                public boolean setSelection(int a, int b) {
                    if (a < 0 || b < 0 || a > value.length() || b > value.length()) return false;
                    start = a; end = b;
                    imm.updateSelection(Editor.this, a, b, -1, -1);
                    return true;
                }
                public boolean commitText(CharSequence replacement, int newCursorPosition) {
                    if (newCursorPosition != 1 || start != 0 || end != value.length()) return false;
                    commits++;
                    value = replacement.toString();
                    start = end = value.length();
                    setText(value + " (" + commits + ")");
                    return true;
                }
                public ExtractedText getExtractedText(ExtractedTextRequest request, int flags) {
                    if (request == null) return null;
                    ExtractedText text = new ExtractedText();
                    text.text = value;
                    text.selectionStart = start;
                    text.selectionEnd = end;
                    text.partialStartOffset = -1;
                    status.setText("opened " + opened + ", read " + (++reads));
                    return text;
                }
            };
        }
    }
}
class PasswordProbe extends Probe {
    int mode;
    Editor createField() {
        return new Editor() {
            public InputConnection onCreateInputConnection(EditorInfo info) {
                int[] types = {
                    InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD,
                    InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
                    InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
                    InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD
                };
                info.inputType = types[mode++] | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
                info.imeOptions = EditorInfo.IME_ACTION_DONE;
                info.initialSelStart = start;
                info.initialSelEnd = end;
                info.setInitialSurroundingText(value);
                return new BaseInputConnection(this, true) {
                    public ExtractedText getExtractedText(ExtractedTextRequest r, int flags) {
                        throw new AssertionError();
                    }
                    public CharSequence getTextBeforeCursor(int n, int flags) { throw new AssertionError(); }
                    public CharSequence getTextAfterCursor(int n, int flags) { throw new AssertionError(); }
                    public CharSequence getSelectedText(int flags) { throw new AssertionError(); }
                    public boolean deleteSurroundingText(int before, int after) {
                        if (before < start || after < value.length() - end) return false;
                        value = value.substring(start, end);
                        start = 0; end = value.length();
                        return true;
                    }
                    public boolean commitText(CharSequence text, int pos) {
                        if (start != 0 || end != value.length()) return false;
                        value = text.toString();
                        start = end = value.length();
                        imm.updateSelection(field, start, end, -1, -1);
                        status.setText(value.equals("sample") ? "committed" : "wrong");
                        return true;
                    }
                };
            }
        };
    }
}
class MonitorProbe extends Probe {
    int firstToken, step;
    Editor createField() {
        return new Editor() {
            public InputConnection onCreateInputConnection(EditorInfo info) {
                info.inputType = InputType.TYPE_CLASS_TEXT;
                info.initialSelStart = start;
                info.initialSelEnd = end;
                info.setInitialSurroundingSubText(value, 0);
                return new BaseInputConnection(this, true) {
                    public ExtractedText getExtractedText(ExtractedTextRequest r, int flags) {
                        if ((flags & GET_EXTRACTED_TEXT_MONITOR) != 0 && firstToken == 0) firstToken = r.token;
                        return null;
                    }
                };
            }
        };
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        field.setOnClickListener(v -> {
            step++;
            if (step == 1) {
                field.requestFocus();
                imm.showSoftInput(field, 0);
            } else if (step == 2) {
                ExtractedText changed = new ExtractedText();
                changed.text = "🍿";
                changed.partialStartOffset = 1;
                changed.partialEndOffset = 4;
                changed.selectionStart = field.start = 3;
                changed.selectionEnd = field.end = 1;
                field.value = "p🍿r";
                imm.updateExtractedText(field, firstToken, changed);
            } else if (step == 3) {
                imm.restartInput(field);
            } else if (step == 4) {
                ExtractedText old = new ExtractedText();
                old.text = "retired";
                old.partialStartOffset = -1;
                imm.updateExtractedText(field, firstToken, old);
                imm.updateSelection(field, 3, 3, -1, -1);
            } else {
                imm.hideSoftInputFromWindow(field.getWindowToken(), 0);
            }
        });
    }
}
class CursorProbe extends Probe {
    Editor createField() {
        return new Editor() {
            public InputConnection onCreateInputConnection(EditorInfo info) {
                info.inputType = InputType.TYPE_CLASS_TEXT;
                info.imeOptions = EditorInfo.IME_ACTION_DONE;
                info.initialSelStart = start;
                info.initialSelEnd = end;
                return new BaseInputConnection(this, true) {
                    public ExtractedText getExtractedText(ExtractedTextRequest req, int flags) { return null; }
                    public CharSequence getTextBeforeCursor(int limit, int flags) { return value.substring(0, start); }
                    public CharSequence getSelectedText(int flags) { return value.substring(start, end); }
                    public CharSequence getTextAfterCursor(int limit, int flags) { return value.substring(end); }
                    public boolean setSelection(int a, int b) { start = a; end = b; return true; }
                    public boolean commitText(CharSequence text, int position) {
                        if (start != 0 || end != value.length()) return false;
                        value = text.toString().toUpperCase();
                        start = end = value.length();
                        return true;
                    }
                    public boolean performEditorAction(int action) {
                        if (action != EditorInfo.IME_ACTION_DONE) return false;
                        value = "";
                        start = end = 0;
                        return true;
                    }
                };
            }
        };
    }
}
class Refocus extends Probe {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        field.setOnClickListener(v -> {
            field.clearFocus();
            field.requestFocus();
            imm.showSoftInput(field, 0);
        });
    }
}
class WrappedProbe extends Probe {
    Editor createField() {
        return new Editor() {
            public InputConnection onCreateInputConnection(EditorInfo info) {
                InputConnection inner = super.onCreateInputConnection(info);
                InputConnectionWrapper commands = new InputConnectionWrapper(inner, true);
                if (commands.performPrivateCommand("probe", null)) throw new AssertionError();
                commands.setTarget(new BaseInputConnection(this, false) {
                    public boolean performPrivateCommand(String action, Bundle data) {
                        return action.equals("probe") && data == null;
                    }
                    public boolean commitContent(InputContentInfo content, int flags, Bundle extras) {
                        return content == null && flags == 1 && extras == null;
                    }
                });
                if (!commands.performPrivateCommand("probe", null) ||
                    !commands.commitContent(null, 1, null)) throw new AssertionError();
                InputConnectionWrapper chain = new InputConnectionWrapper(null, false);
                chain.setTarget(inner);
                try {
                    chain.setTarget(null);
                    throw new AssertionError();
                } catch (SecurityException expected) {}
                return new InputConnectionWrapper(chain, false) {
                    public boolean commitText(CharSequence text, int pos) {
                        return super.commitText(text.toString().toUpperCase(), pos);
                    }
                    public boolean performEditorAction(int action) {
                        return super.performEditorAction(action) && super.setSelection(0, 0);
                    }
                };
            }
        };
    }
}
class RangeProbe extends Probe {
    Editor createField() {
        return new Editor() {
            public InputConnection onCreateInputConnection(EditorInfo info) {
                return new InputConnectionWrapper(super.onCreateInputConnection(info), false) {
                    public boolean commitText(CharSequence text, int pos) {
                        if (pos != 1) return false;
                        String insert = text.toString();
                        setText("range " + start + "," + end + " +" + insert.length());
                        if (insert.equals("!")) insert = "!!";
                        value = value.substring(0,start) + insert + value.substring(end);
                        start = end = start + insert.length();
                        return true;
                    }
                };
            }
        };
    }
}
class SelectionRestart extends Probe {
    Editor createField() {
        return new Editor() {
            public InputConnection onCreateInputConnection(EditorInfo info) {
                return new InputConnectionWrapper(super.onCreateInputConnection(info), false) {
                    public boolean setSelection(int a, int b) {
                        imm.restartInput(field);
                        return true;
                    }
                    public boolean commitText(CharSequence text, int pos) { throw new AssertionError(); }
                };
            }
        };
    }
}
class NoEditor extends Probe {
    Editor createField() {
        return new Editor() {
            public InputConnection onCreateInputConnection(EditorInfo info) {
                status.setText("declined " + (++opened));
                return null;
            }
        };
    }
}
class RejectProbe extends Probe {
    Editor createField() {
        return new Editor() {
            public InputConnection onCreateInputConnection(EditorInfo info) {
                InputConnection inner = super.onCreateInputConnection(info);
                if (opened > 1) {
                    // Reject edits when no API exposes the existing contents.
                    return new BaseInputConnection(this, true) {
                        public boolean commitText(CharSequence text, int pos) { throw new AssertionError(); }
                    };
                }
                return new InputConnectionWrapper(inner, false) {
                    int step;
                    public boolean beginBatchEdit() { step = 1; return true; }
                    public boolean finishComposingText() { if (step == 1) step++; return true; }
                    public boolean commitText(CharSequence text, int pos) {
                        if (step == 2 && start == 0 && end == value.length()) step++;
                        return false;
                    }
                    public boolean endBatchEdit() {
                        setText("batch " + step + " selection " + start + "," + end);
                        return false;
                    }
                };
            }
        };
    }
}
@SuppressWarnings("deprecation")
class SelectionProbe extends Probe {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        field.setOnClickListener(v -> {
            ActionMode bar = v.startActionMode(new ActionMode.Callback2() {
                public boolean onCreateActionMode(ActionMode m, Menu menu) { return true; }
                public boolean onPrepareActionMode(ActionMode m, Menu menu) { return false; }
                public boolean onActionItemClicked(ActionMode m, MenuItem item) { return false; }
                public void onDestroyActionMode(ActionMode m) {}
            }, ActionMode.TYPE_FLOATING);
            if (bar != null) throw new AssertionError();
            Magnifier lens = new Magnifier(v);
            lens.setZoom(2f);
            if (lens.getWidth() <= 0 || lens.getHeight() <= 0 || lens.getZoom() != 2f) throw new AssertionError();
            lens.show(2f, 4f);
            lens.update();
            lens.dismiss();
            field.requestFocus();
            imm.showSoftInput(field, 0);
        });
    }
}
class InsetsProbe extends Probe {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        field.setOnApplyWindowInsetsListener((v, insets) -> {
            int ime = WindowInsets.Type.ime();
            status.setText("keyboard " + insets.isVisible(ime) + " " + insets.getInsets(ime).bottom);
            return insets;
        });
        field.setOnClickListener(v -> {
            field.requestFocus();
            field.getWindowInsetsController().show(WindowInsets.Type.ime());
        });
    }
}
`
let dex
const open = (name='Probe') => runtime(dex ??= compileJava(source, 31), name)

test('showSoftInput connects the focused View once and reads its initial text and selection', sdkTest, t => {
  const {guest, draw, click} = open()
  t.after(() => guest.close())
  draw()
  assert.equal(guest.editor(), undefined)
  assert.equal(guest.editorInputType(),0)
  click()
  const editor = guest.editor()
  assert.ok(editor?.id > 0)
  assert.equal(guest.editorInputType(editor.id),0x20001)
  assert.deepEqual(editor, {
    id:editor.id, value:'paper', start:1, end:4, action:3, multiline:true, secure:false,
  })
  assert.deepEqual(guest.editor(),editor)
  assert.ok(draw().includes('opened 1, read 1'))
})

test('a focused View can decline input without being queried again on each frame', sdkTest, t => {
  const {guest, draw, click} = open('NoEditor')
  t.after(() => guest.close())
  draw()
  click()
  for (let i=0; i<100; i++) assert.equal(guest.editor(),undefined)
  assert.equal(guest.edit('ignored',7,7),false)
  assert.equal(guest.keyboardHeight(100),false)
  assert.ok(draw().includes('declined 1'))
})

test('a full edit uses the guest connection and moving the caret does not commit again', sdkTest, t => {
  const {guest, draw, click} = open()
  t.after(() => guest.close())
  draw()
  click()
  const initial = guest.editor()
  const value = '🍿 and thé'
  assert.equal(guest.edit(value, 2, 6, initial.id),true)
  assert.ok(draw().includes(value + ' (1)'))
  assert.deepEqual(guest.editor(),{...initial,value,start:2,end:6})
  assert.equal(guest.edit(value, 6, 6, initial.id),true)
  assert.deepEqual(guest.editor(),{...initial,value,start:6,end:6})
  assert.ok(draw().includes(value + ' (1)'))
  assert.equal(guest.edit('',0,0),true)
  assert.equal(guest.editor().value,'')
  assert.ok(draw().includes(' (2)'))
})

test('middle edits commit only the changed range and keep the guest’s filtered caret', sdkTest, t => {
  const {guest,draw,click} = open('RangeProbe')
  t.after(() => guest.close())
  draw()
  click()
  const initial = guest.editor()
  function change(value,caret,range,result=value,position=caret) {
    assert.ok(guest.edit(value,caret,caret,initial.id))
    assert.ok(draw().includes('range ' + range))
    assert.deepEqual(guest.editor(),{...initial,value:result,start:position,end:position})
  }
  change('pAr',2,'1,4 +1')
  change('pAeer',4,'2,2 +2')
  change('pAeeer',3,'2,2 +1')
  change('pAeer',2,'2,3 +0')
  change('pA!eer',3,'2,2 +1','pA!!eer',4)
  change('peer',1,'1,4 +0')
  assert.ok(guest.edit('per',3,0,initial.id))
  assert.deepEqual(guest.editor(),{...initial,value:'per',start:3,end:0})
})

test('IME ranges never split a surrogate pair when only one half changes', sdkTest, t => {
  const {guest,draw,click} = open('RangeProbe')
  t.after(() => guest.close())
  draw()
  click()
  const initial = guest.editor()
  for (const emoji of ['😀','😁','\u{1fa01}']) {
    const value = 'p' + emoji + 'r'
    assert.ok(guest.edit(value,3,3,initial.id))
    assert.ok(draw().includes(emoji === '😀' ? 'range 1,4 +2' : 'range 1,3 +2'))
    assert.deepEqual(guest.editor(),{...initial,value,start:3,end:3})
  }
  assert.ok(guest.edit('pr',1,1,initial.id))
  assert.ok(draw().includes('range 1,3 +0'))
  assert.deepEqual(guest.editor(),{...initial,value:'pr',start:1,end:1})
})

test('a connection replaced during range selection cannot receive the pending commit', sdkTest, t => {
  const {guest,draw,click} = open('SelectionRestart')
  t.after(() => guest.close())
  draw()
  click()
  const initial = guest.editor()
  assert.equal(guest.edit('papXer',4,4,initial.id),false)
  const next = guest.editor()
  assert.notEqual(next.id,initial.id)
  assert.deepEqual(next,{...initial,id:next.id})
  assert.equal(guest.edit('late',4,4,initial.id),false)
})

test('submit sends the requested IME action and dismiss closes exactly one connection', sdkTest, t => {
  const {guest, draw, click} = open()
  t.after(() => guest.close())
  draw()
  assert.equal(guest.submitEditor(),false)
  assert.equal(guest.hideEditor(),false)
  click()
  const {id} = guest.editor()
  assert.equal(guest.submitEditor(id),true)
  assert.equal(guest.hideEditor(id),true)
  assert.equal(guest.editor(),undefined)
  assert.equal(guest.hideEditor(id),false)
  assert.ok(draw().includes('closed 1, action 3'))
  click()
  const next = guest.editor()
  assert.notEqual(next.id,id)
  assert.equal(guest.edit('stale',5,5,id),false)
  assert.equal(guest.submitEditor(id),false)
  assert.equal(guest.hideEditor(id),false)
  assert.deepEqual(guest.editor(),next)
  assert.equal(guest.hideEditor(),true)
  assert.ok(draw().includes('closed 2, action 3'))
})

test('the measured IME inset is delivered to the guest and cleared on dismissal', sdkTest, t => {
  const {guest, draw, click} = open('InsetsProbe')
  t.after(() => guest.close())
  assert.ok(draw().includes('keyboard false 0'))
  assert.equal(guest.keyboardHeight(500),false)
  click()
  const {id} = guest.editor()
  assert.equal(guest.keyboardHeight(500),true)
  assert.ok(draw().includes('keyboard true 500'))
  assert.equal(guest.keyboardHeight(500),false)
  assert.equal(guest.keyboardHeight(300),true)
  assert.ok(draw().includes('keyboard true 300'))
  assert.equal(guest.hideEditor(id),true)
  assert.ok(draw().includes('keyboard false 0'))
})

test('suspension retires a live connection and rejects late edits after resume or close', sdkTest, () => {
  const {guest, draw, click} = open()
  draw()
  click()
  const {id} = guest.editor()
  guest.suspend(true)
  assert.equal(guest.editor(),undefined)
  assert.equal(guest.edit('old',3,3,id),false)
  guest.suspend(false)
  assert.ok(draw().includes('closed 1, action 0'))
  assert.equal(guest.editor(),undefined)
  click()
  const next = guest.editor()
  assert.notEqual(next.id,id)
  assert.equal(guest.edit('old',3,3,id),false)
  guest.close()
  assert.equal(guest.editor(),undefined)
  assert.equal(guest.edit('late',4,4,next.id),false)
  assert.equal(guest.submitEditor(),false)
  assert.equal(guest.hideEditor(),false)
})

test('dropping and reacquiring focus in one callback invalidates the old connection', sdkTest, t => {
  const {guest, draw, click} = open('Refocus')
  t.after(() => guest.close())
  draw()
  click()
  const {id} = guest.editor()
  click()
  assert.equal(guest.edit('late',4,4,id),false)
  const current = guest.editor()
  assert.notEqual(current.id,id)
  assert.equal(guest.editorInputType(id),0)
  assert.equal(guest.editorInputType(current.id),0x20001)
  assert.equal(current.value,'paper')
  assert.ok(draw().includes('opened 2, read 2'))
})

test('cursor queries recover the complete selection and reflect guest text filtering', sdkTest, t => {
  const {guest, draw, click} = open('CursorProbe')
  t.after(() => guest.close())
  draw()
  click()
  const initial = guest.editor()
  assert.deepEqual(initial,{id:initial.id,value:'paper',start:1,end:4,action:6,multiline:false,secure:false})
  assert.ok(guest.edit('example',7,7,initial.id))
  assert.deepEqual(guest.editor(),{...initial,value:'EXAMPLE',start:7,end:7})
  assert.ok(guest.submitEditor(initial.id))
  assert.deepEqual(guest.editor(),{...initial,value:'',start:0,end:0})
})

test('password variations never extract text or expose the original or edited caret', sdkTest, t => {
  const {guest, draw, click} = open('PasswordProbe')
  t.after(() => guest.close())
  draw()
  for (let i=0; i<4; i++) {
    click()
    const initial = guest.editor()
    assert.deepEqual(initial,{id:initial.id,value:'',start:0,end:0,action:6,multiline:false,secure:true})
    assert.equal(guest.editorInputType(initial.id),0x80000 | [0x81,0x91,0xe1,0x12][i])
    assert.equal(guest.edit('sample',6,6,initial.id),true)
    assert.ok(draw().includes('committed'))
    assert.deepEqual(guest.editor(),initial)
    assert.equal(guest.hideEditor(initial.id),true)
    assert.equal(guest.editorInputType(initial.id),0)
    draw()
  }
})

test('initial surrounding text, partial monitor updates and restarts honor Android request tokens', sdkTest, t => {
  const {guest, draw, click} = open('MonitorProbe')
  t.after(() => guest.close())
  draw()
  click()
  const first = guest.editor()
  assert.deepEqual(first,{id:first.id,value:'paper',start:1,end:4,action:0,multiline:false,secure:false})
  click()
  const changed = guest.editor()
  assert.deepEqual(changed,{...first,value:'p🍿r',start:3,end:1})
  click()
  const next = guest.editor()
  assert.notEqual(next.id,first.id)
  assert.deepEqual(next,{...changed,id:next.id})
  click()
  assert.deepEqual(guest.editor(),{...next,end:3})
  click()
  assert.equal(guest.editor(),undefined)
})

test('nested InputConnectionWrappers forward guest calls and retain individual overrides', sdkTest, t => {
  const {guest, draw, click} = open('WrappedProbe')
  t.after(() => guest.close())
  draw()
  click()
  const initial = guest.editor()
  assert.equal(initial.value,'paper')
  assert.ok(guest.edit('sample',1,4,initial.id))
  assert.deepEqual(guest.editor(),{...initial,value:'SAMPLE',start:1,end:4})
  assert.ok(guest.submitEditor(initial.id))
  assert.deepEqual(guest.editor(),{...initial,value:'SAMPLE',start:0,end:0})
  assert.ok(guest.hideEditor(initial.id))
  assert.ok(draw().includes('closed 1, action 3'))
})

test('a selection survives a declined action mode and the Magnifier lifecycle', sdkTest, t => {
  const {guest, draw, click} = open('SelectionProbe')
  t.after(() => guest.close())
  draw()
  click()
  const editor = guest.editor()
  assert.equal(editor.value.slice(editor.start,editor.end),'ape')
})

test('a refused replacement ends its batch, restores the selection and never appends blindly', sdkTest, t => {
  const {guest, draw, click} = open('RejectProbe')
  t.after(() => guest.close())
  draw()
  click()
  const initial = guest.editor()
  assert.equal(guest.edit('other',5,5,initial.id),false)
  assert.ok(draw().includes('batch 3 selection 1,4'))
  assert.deepEqual(guest.editor(),initial)
  assert.ok(guest.hideEditor(initial.id))
  draw()
  click()
  assert.equal(guest.edit('other',5,5,guest.editor().id),false)
})

test('IME snapshots preserve Java UTF-16 code units and reject malformed host requests', sdkTest, t => {
  const {guest, draw, click} = open()
  t.after(() => guest.close())
  draw()
  assert.equal(guest.edit('before focus',0,0),false)
  click()
  const initial = guest.editor()
  const {id} = initial
  for (const [value,start,end] of [['x',-1,1],['x',0,2],['x',0.5,0],[null,0,0],['x'.repeat(65536),0,0]]) {
    assert.equal(guest.edit(value,start,end,id),false)
  }
  assert.deepEqual(guest.editor(),initial)
  assert.ok(draw().includes('opened 1, read 1'))
  assert.ok(guest.keyboardHeight(300))
  for (const h of [-1,NaN,Infinity,2**64]) assert.equal(guest.keyboardHeight(h),false)
  const value = '\uFEFF' + 'abcdef'.repeat(6) + '🍿\uD800'
  assert.ok(guest.edit(value,value.length,1,id))
  assert.deepEqual(guest.editor(),{...initial,value,start:value.length,end:1})
})
