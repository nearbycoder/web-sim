import assert from 'node:assert/strict'
import test from 'node:test'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,sdkTest} from './dex-helpers.mjs'
import {byId,metrics} from '../runtime/devices.mjs'

let dex
function program() {
  return dex??=compileJava(`
    import android.app.Activity;
    import android.content.*;
    import android.database.Cursor;
    import android.net.Uri;
    import android.os.Bundle;
    import android.provider.*;
    import android.widget.TextView;
    import java.io.*;

    class Pick extends Activity {
      TextView message;
      int replies;
      public void onCreate(Bundle state) {
        super.onCreate(state);
        message = new TextView(this);
        message.setText("ready");
        setContentView(message);
        if (state==null) startActivityForResult(chooser(),371);
      }
      Intent chooser() {
        return new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
      }
      public void onActivityResult(int code,int status,Intent intent) {
        super.onActivityResult(code,status,intent);
        ++replies;
        try { message.setText(code+"/"+replies+"/"+handle(status,intent)); }
        catch (Exception ex) { throw new RuntimeException(ex); }
      }
      String handle(int status,Intent intent) throws Exception {
        if (status==RESULT_CANCELED && intent==null) return "cancel";
        if (status!=RESULT_OK || intent.getFlags()!=Intent.FLAG_GRANT_READ_URI_PERMISSION) return "flags";
        Intent copy = new Intent(intent);
        ClipData clip = copy.getClipData();
        if (clip==null) return describe(copy.getData());
        if (copy.getData()!=null) return "unexpected primary";
        String out=""+clip.getDescription().getMimeTypeCount();
        for (int i=0;i<clip.getItemCount();i++) out+="|"+describe(clip.getItemAt(i).getUri());
        return out;
      }
      String describe(Uri uri) throws Exception {
        ContentResolver c=getContentResolver();
        Uri parsed=Uri.parse(uri.toString());
        String[] projection={OpenableColumns.SIZE,OpenableColumns.DISPLAY_NAME};
        Cursor cursor=c.query(parsed,projection,null,null,null);
        if (cursor.getCount()!=1 || !cursor.moveToFirst()) return "no cursor";
        int index=cursor.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME);
        String name=cursor.getString(index);
        long size=cursor.getLong(cursor.getColumnIndex(OpenableColumns.SIZE));
        cursor.close();
        InputStream input=c.openInputStream(parsed);
        int first=input.read();
        byte[] block=new byte[8];
        int n=input.read(block,2,3);
        int last=n>0 ? block[n+1]&255 : -1;
        input.close();
        return name+"/"+c.getType(parsed)+"/"+size+"/"+first+"/"+n+"/"+last;
      }
    }
    class Media extends Pick {
      Intent chooser() {
        return new Intent(MediaStore.ACTION_PICK_IMAGES).putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX,3);
      }
    }
    class Images extends Pick {
      Intent chooser() { return new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*"); }
    }
    class Documents extends Pick {
      Intent chooser() {
        return new Intent(Intent.ACTION_GET_CONTENT).setType("*/*")
          .putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"application/pdf","text/plain","text/plain"})
          .putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true);
      }
    }
    class Folder extends Pick {
      Intent chooser() { return new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE); }
    }
    class Retry extends Pick {
      String handle(int status,Intent intent) throws Exception {
        if (replies==1) startActivityForResult(chooser(),372,null);
        return super.handle(status,intent);
      }
    }
    class Deferred extends Pick implements android.view.View.OnClickListener {
      static Uri value;
      public void onCreate(Bundle state) {
        super.onCreate(state);
        message.setOnClickListener(this);
        if (value!=null) message.setText("restored");
      }
      String handle(int status,Intent intent) {
        value=intent.getData(); return "stored";
      }
      public void onClick(android.view.View v) {
        try { message.setText(describe(value)); }
        catch (Exception ex) { throw new RuntimeException(ex); }
      }
    }
    class Permissions extends Pick {
      String handle(int status,Intent intent) throws Exception {
        ContentResolver c=getContentResolver();
        Uri value=intent.getData();
        try { c.takePersistableUriPermission(value,Intent.FLAG_GRANT_READ_URI_PERMISSION); return "persisted"; }
        catch (SecurityException expected) {}
        Uri other=Uri.parse(value.toString()+"/forged");
        if (c.getType(other)!=null || c.query(other,null,null,null,null)!=null) return "leak";
        try { c.openInputStream(other); return "forged"; }
        catch(FileNotFoundException expected) {}
        return "temporary";
      }
    }
    class Busy extends Pick {
      public void onCreate(Bundle state) {
        super.onCreate(state);
        startActivityForResult(chooser(),373);
      }
    }
    class Full extends Pick {
      Intent chooser() { return super.chooser().putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true); }
      String handle(int status,Intent intent) {
        if (replies==1) {startActivityForResult(chooser(),372); return "selected";}
        return status==RESULT_CANCELED ? "cancel":"unexpected";
      }
    }
    class AllBytes extends Pick {
      Intent chooser() { return super.chooser().putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true); }
      String handle(int status,Intent intent) throws Exception {
        ClipData clip=intent.getClipData();
        String result="";
        byte[] block=new byte[8192];
        for (int i=0;i<clip.getItemCount();i++) {
          InputStream stream=getContentResolver().openInputStream(clip.getItemAt(i).getUri());
          int bytes=0;
          while (true) {
            int n=stream.read(block);
            if (n<0) break;
            if (block[0]!=(byte)i || block[n-1]!=(byte)(i+30)) return "wrong bytes";
            bytes+=n;
          }
          stream.close(); result+=bytes+",";
        }
        return result;
      }
    }
  `,33)
}

function launch(t,activity,services) {
  const labels=[],buttons=[]
  const guest=openDex(program(),{
    bundle:'example.picker',title:'Picker',android:{activity,target:35},
  },{
    box(){},control:(...args)=>buttons.push(args),measure:(s,size)=>s.length*size/2,label:s=>labels.push(s),
  },undefined,undefined,undefined,services)
  t.after(guest.close)
  guest.connectivity(false,false)
  guest.configure(phone,false)
  function draw() {
    labels.length=0; buttons.length=0
    guest.render()
    return labels.join('')
  }
  return {guest,draw,buttons}
}
const file=(name='data.txt',type='text/plain',bytes=new Uint8Array([1,2,3,255]))=>({name,type,bytes})
test('one read-only URI returns independent metadata and bytes through ContentResolver',sdkTest,t=>{
  const {guest,draw}=launch(t,'Pick')
  const request=guest.pendingPicker()
  assert.deepEqual(request,{kind:'document',id:1,multiple:false,limit:1,maxBytes:1048576,maxTotalBytes:4194304,accept:['*/*']})
  assert.equal(guest.pickerResult(request.id,[file('Café📝.txt')]),true)
  assert.equal(draw(),'371/1/Café📝.txt/text/plain/4/1/3/255')
  assert.equal(guest.pendingPicker(),undefined)
  assert.equal(guest.pickerResult(request.id,[]),false)
})
test('photo and video chooser enforces accepted types and returns ClipData in user order',sdkTest,t=>{
  const {guest,draw}=launch(t,'Media')
  const {id,kind,multiple,limit,accept}=guest.pendingPicker()
  assert.equal(kind,'media')
  assert.deepEqual(accept,['image/*','video/*'])
  assert.equal(limit,3)
  assert.equal(multiple,true)
  assert.equal(guest.pickerResult(id,[file('a.png','image/png'),file()]),false)
  assert.equal(guest.pickerResult(id,[file('first.mp4','VIDEO/MP4'),file('second.png','image/png')]),true)
  assert.equal(draw(),'371/1/2|first.mp4/video/mp4/4/1/3/255|second.png/image/png/4/1/3/255')
})
test('restricted media and document type filters reject unselected types without consuming the request',sdkTest,t=>{
  const {guest}=launch(t,'Images')
  const {guest:docs,draw}=launch(t,'Documents')
  const {id}=guest.pendingPicker()
  assert.equal(guest.pickerResult(id,[file('a.mp4','video/mp4')]),false)
  const request=docs.pendingPicker()
  assert.deepEqual(request.accept,['application/pdf','text/plain'])
  assert.equal(request.multiple,true)
  assert.equal(docs.pickerResult(request.id,[file('a.png','image/png')]),false)
  assert.equal(docs.pickerResult(request.id,[file('empty.pdf','application/pdf',new Uint8Array())]),true)
  assert.equal(draw(),'371/1/empty.pdf/application/pdf/0/-1/-1/-1')
})
test('directory grants cancel, notify after dispatch, then leave idle polling entirely in JS',sdkTest,async t=>{
  const notices=[]
  let probes=0
  const {guest,draw}=launch(t,'Folder',{pickerUnavailable:r=>notices.push(r),isActive:()=>{probes++;return true}})
  assert.deepEqual(notices,[])
  await Promise.resolve()
  assert.deepEqual(notices,['directory'])
  probes=0
  for(let i=0;i<10000;i++) guest.pendingPicker()
  assert.equal(probes,0)
  assert.equal(guest.pendingPicker(),undefined)
  assert.equal(draw(),'371/1/cancel')
})
test('a second launch inside onActivityResult rejects stale replies and closed-VM calls',sdkTest,t=>{
  const {guest,draw}=launch(t,'Retry')
  const {id}=guest.pendingPicker()
  assert.equal(guest.pickerResult(id,[]),true)
  assert.equal(draw(),'371/1/cancel')
  const request=guest.pendingPicker()
  assert.notEqual(id,request.id)
  assert.equal(guest.pickerResult(id,[file()]),false)
  assert.equal(guest.pickerResult(request.id,[file()]),true)
  assert.equal(draw(),'372/2/data.txt/text/plain/4/1/3/255')
  guest.close()
  assert.equal(guest.pendingPicker(),undefined)
  assert.equal(guest.pickerResult(request.id,[]),false)
})
test('no persistable permission, directory traversal or forged URI access',sdkTest,t=>{
  const {guest,draw}=launch(t,'Permissions')
  assert.equal(guest.pickerResult(guest.pendingPicker().id,[file()]),true)
  assert.equal(draw(),'371/1/temporary')
})
test('bad file descriptors, paths, wrong counts and oversized files preserve the prompt',sdkTest,t=>{
  const {guest,draw}=launch(t,'Pick')
  const {id}=guest.pendingPicker()
  for (const files of [null,{},[null],[file(),file()], [file('')],[file('../x')],[file('x\\y')],[file('.')],[file('a'.repeat(256))],
      [file('a','text/*')],[file('x','text/plain',new ArrayBuffer(5))],[file('x','text/plain',new Uint8Array(1048577))]]) {
    assert.equal(guest.pickerResult(id,files),false)
  }
  const transferred=file()
  structuredClone(transferred.bytes,{transfer:[transferred.bytes.buffer]})
  assert.equal(guest.pickerResult(id,[transferred]),false)
  assert.equal(guest.pendingPicker().id,id)
  assert.equal(guest.pickerResult(id,[file('x','')]),true)
  assert.equal(draw(),'371/1/x/application/octet-stream/4/1/3/255')
})
test('full 4 MiB of selected files read as independent bounded packed streams',sdkTest,t=>{
  const {guest,draw}=launch(t,'AllBytes')
  const {id}=guest.pendingPicker()
  const files=Array.from({length:4},(_,i)=>{
    const bytes=new Uint8Array(1048576).fill(i)
    for (let at=8191;at<bytes.length;at+=8192) bytes[at]=i+30
    return file('part'+i+'.bin','application/octet-stream',bytes)
  })
  assert.equal(guest.pickerResult(id,[...files,file()]),false)
  assert.equal(guest.pickerResult(id,files),true)
  assert.equal(draw(),'371/1/1048576,1048576,1048576,1048576,')
})
test('selected bytes are copied immediately and stay readable on a later event',sdkTest,t=>{
  const {guest,draw,buttons}=launch(t,'Deferred')
  const {id}=guest.pendingPicker()
  guest.suspend(true)
  assert.equal(guest.pendingPicker(),undefined)
  assert.equal(guest.pickerResult(id,[]),false)
  guest.suspend(false)
  const original=file()
  assert.equal(guest.pickerResult(id,[original]),true)
  original.bytes.fill(127)
  assert.equal(draw(),'371/1/stored')
  assert.equal(guest.activate(buttons[0][0]),true)
  assert.equal(draw(),'data.txt/text/plain/4/1/3/255')
})
test('a pending result and temporary read grant follow Activity recreation in the same task',sdkTest,t=>{
  const {guest,draw,buttons}=launch(t,'Deferred')
  const {id}=guest.pendingPicker()
  const tablet=metrics(byId.get('pixel-tablet'))
  guest.configure(tablet,false)
  assert.equal(guest.pendingPicker().id,id)
  assert.equal(guest.pickerResult(id,[file()]),true)
  assert.equal(draw(),'371/1/stored')
  guest.configure(phone,false)
  assert.equal(draw(),'restored')
  assert.equal(guest.activate(buttons[0][0]),true)
  assert.equal(draw(),'data.txt/text/plain/4/1/3/255')
})
test('a competing launch cancels without replacing the original pending request',sdkTest,async t=>{
  const reasons=[]
  const {guest,draw}=launch(t,'Busy',{pickerUnavailable:r=>reasons.push(r)})
  await Promise.resolve()
  assert.deepEqual(reasons,['busy'])
  assert.equal(draw(),'373/1/cancel')
  assert.equal(guest.pickerResult(guest.pendingPicker().id,[file()]),true)
  assert.equal(draw(),'371/2/data.txt/text/plain/4/1/3/255')
})
test('exhausting the temporary per-task quota cancels the next launch and reports capacity',sdkTest,async t=>{
  const reasons=[]
  const {guest,draw}=launch(t,'Full',{pickerUnavailable:r=>reasons.push(r)})
  const item=file('page.pdf','application/pdf',new Uint8Array(1048576))
  assert.equal(guest.pickerResult(guest.pendingPicker().id,new Array(4).fill(item)),true)
  await Promise.resolve()
  assert.deepEqual(reasons,['capacity'])
  assert.equal(draw(),'372/2/cancel')
  assert.equal(guest.pendingPicker(),undefined)
})
