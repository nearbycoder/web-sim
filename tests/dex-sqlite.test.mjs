import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import {openDexPreferences} from '../web/dex-preferences.mjs'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,sdkTest} from './dex-helpers.mjs'

// Compile ordinary Android callers, including overrides invoked from Oil.
// Only the existing guest file snapshot crosses a cold DEX restart.
const source=String.raw`
import android.app.Activity;
import android.os.*;
import android.content.*;
import android.database.*;
import android.database.sqlite.*;
import android.widget.*;
import java.io.*;
import java.nio.channels.*;

public abstract class Probe extends Activity {
    abstract String run() throws IOException;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView label=new TextView(this);
        try { label.setText(run()); } catch(IOException e) { label.setText("unexpected I/O failure"); }
        setContentView(label);
    }
}

class Helper extends SQLiteOpenHelper {
    String events="";
    boolean fail;
    Helper(Context c,int version) { super(c,"store.db",null,version); }
    public void onConfigure(SQLiteDatabase db) {
        super.onConfigure(db);
        if(db.inTransaction()) throw new IllegalStateException("early transaction");
        db.setForeignKeyConstraintsEnabled(true);
        events+="configure ";
    }
    public void onCreate(SQLiteDatabase db) {
        if(!db.inTransaction() || db.getVersion()!=0) throw new IllegalStateException("create");
        db.execSQL("CREATE TABLE entries(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL)");
        db.execSQL("INSERT INTO entries(name) VALUES(?)",new Object[]{"雪"});
        events+="create ";
    }
    public void onUpgrade(SQLiteDatabase db,int from,int to) {
        if(!db.inTransaction() || db.getVersion()!=from || from!=1 || to!=2) throw new IllegalStateException("upgrade");
        db.execSQL("ALTER TABLE entries ADD COLUMN value INTEGER DEFAULT 7");
        db.execSQL("UPDATE entries SET value=value+1");
        if(fail) throw new IllegalStateException("stop migration");
        events+="upgrade ";
    }
    public void onOpen(SQLiteDatabase db) {
        super.onOpen(db);
        if(db.inTransaction()) throw new IllegalStateException("late transaction");
        events+="open";
    }
}
class Create extends Probe {
    String run() {
        Helper h=new Helper(this,1);
        SQLiteDatabase db=h.getWritableDatabase();
        if(db!=h.getReadableDatabase() || db!=h.getWritableDatabase() || !db.isOpen() || db.isReadOnly()) return "reuse";
        if(!h.getDatabaseName().equals("store.db") || !db.getPath().equals(getDatabasePath("store.db").getPath())) return "path";
        if(db.getVersion()!=1 || !db.needUpgrade(2) || !db.isDatabaseIntegrityOk()) return "version";
        if(DatabaseUtils.longForQuery(db,"PRAGMA foreign_keys",null)!=1) return "configure";
        h.close(); h.close();
        if(db.isOpen() || databaseList().length!=1 || getDatabasePath("store.db").length()==0) return "close";
        return h.events;
    }
}
class Fail extends Probe {
    String run() {
        Helper h=new Helper(this,2);
        h.fail=true;
        try { h.getWritableDatabase(); return "unexpected upgrade"; }
        catch(IllegalStateException expected) {
            if(!"stop migration".equals(expected.getMessage())) return "wrong exception";
        }
        Helper old=new Helper(this,1);
        SQLiteDatabase db=old.getReadableDatabase();
        if(db.getVersion()!=1 || db.inTransaction() || !old.events.equals("configure open")) return "transaction";
        Cursor c=db.rawQuery("SELECT * FROM entries",null);
        if(c.getColumnIndex("value")!=-1 || !c.moveToFirst() || !c.getString(1).equals("雪")) return "rollback";
        c.close(); old.close();
        h.fail=false;
        db=h.getWritableDatabase();
        if(db.getVersion()!=2 || db.compileStatement("SELECT value FROM entries").simpleQueryForLong()!=8) return "retry";
        h.close();
        return h.events;
    }
}
class Reopen extends Probe {
    String run() {
        Helper lower=new Helper(this,1);
        try { lower.getWritableDatabase(); return "unexpected downgrade"; }
        catch(SQLiteException expected) {}
        Helper h=new Helper(this,2);
        SQLiteDatabase db=h.getReadableDatabase();
        if(db.getVersion()!=2 || !db.isDatabaseIntegrityOk()) return "version";
        if(!"雪".equals(DatabaseUtils.stringForQuery(db,"SELECT name FROM entries WHERE value=?",new String[]{"8"}))) return "data";
        h.close();
        return h.events;
    }
}
class Empty extends Probe {
    String run() { return databaseList().length==0 && !getDatabasePath("store.db").exists() ? "ok" : "unexpected file"; }
}
class Versions extends Probe {
    String run() {
        Helper h=new Helper(this,2);
        SQLiteDatabase db=h.getWritableDatabase();
        boolean wal=db.enableWriteAheadLogging();
        String mode=DatabaseUtils.stringForQuery(db,"PRAGMA journal_mode",null);
        if(wal!=db.isWriteAheadLoggingEnabled() || wal!="wal".equalsIgnoreCase(mode)) return "journal";
        db.disableWriteAheadLogging();
        h.close();
        Helper lower=new Helper(this,1) {
            public void onDowngrade(SQLiteDatabase db,int from,int to) {
                if(from!=2 || to!=1 || !db.inTransaction()) throw new IllegalStateException();
                db.execSQL("UPDATE entries SET name='older'");
                events+="downgrade ";
            }
        };
        db=lower.getWritableDatabase();
        if(!lower.events.equals("configure downgrade open") || db.getVersion()!=1) return "downgrade";
        lower.close();
        File file=getDatabasePath("store.db");
        if(!file.setReadOnly()) return "mode";
        Helper read=new Helper(this,1);
        db=read.getReadableDatabase();
        if(!db.isReadOnly() || !"older".equals(DatabaseUtils.stringForQuery(db,"SELECT name FROM entries",null))) return "read";
        try { read.getWritableDatabase(); return "writable"; } catch(SQLiteCantOpenDatabaseException expected) {}
        if(!db.isOpen() || !file.setWritable(true) || read.getWritableDatabase().isReadOnly()) return "retry";
        read.close();
        return "ok";
    }
}

class Typed extends Probe {
    String run() {
        SQLiteDatabase db=SQLiteDatabase.create(null);
        db.execSQL("CREATE TABLE t (k INTEGER PRIMARY KEY, f REAL, s TEXT, b BLOB, n TEXT)");
        String text="β\000雪😀'; DELETE FROM t; --";
        long key=9223372036854775806L;
        SQLiteStatement insert=db.compileStatement("INSERT INTO t VALUES(?,?,?,?,?)");
        insert.bindLong(1,key); insert.bindDouble(2,-0.125); insert.bindString(3,text);
        insert.bindBlob(4,new byte[]{0,-1,127,-128}); insert.bindNull(5);
        if(insert.executeInsert()!=key) return "rowid";
        insert.clearBindings();
        insert.bindLong(1,-2); insert.bindBlob(4,new byte[0]); insert.execute(); insert.close();
        Cursor c=db.rawQuery("SELECT k,f,s,b,n FROM t ORDER BY k DESC",null);
        if(!c.isBeforeFirst() || c.getCount()!=2 || c.getColumnCount()!=5 || !c.moveToNext() || !c.isFirst()) return "first";
        if(c.getType(0)!=1 || c.getLong(0)!=key || c.getType(1)!=2 || c.getDouble(1)!=-0.125 || c.getFloat(1)!=-0.125f) return "numbers";
        if(c.getType(2)!=3 || !text.equals(c.getString(2)) || c.getColumnIndexOrThrow("t.S")!=2) return "text";
        if(c.getType(3)!=4 || c.getBlob(3).length!=4 || c.getBlob(3)[3]!=-128) return "blob";
        if(!c.isNull(4) || c.getType(4)!=0 || c.getString(4)!=null || c.getInt(4)!=0 || c.getBlob(4)!=null) return "null";
        if(!c.getColumnNames()[3].equals("b") || !c.getColumnName(0).equals("k")) return "metadata";
        if(!c.moveToLast() || c.getLong(0)!=-2 || c.getBlob(3).length!=0 || !c.isNull(2) || !c.isLast()) return "last";
        if(c.moveToNext() || !c.isAfterLast() || !c.moveToPrevious() || !c.move(-1) || c.getPosition()!=0) return "move";
        c.close(); if(!c.isClosed()) return "closed";
        SQLiteStatement update=db.compileStatement("UPDATE t SET n=? WHERE s=?");
        update.bindAllArgsAsStrings(new String[]{"updated",text});
        if(update.executeUpdateDelete()!=1) return "updated";
        if(!db.compileStatement("SELECT n FROM t WHERE n IS NOT NULL").simpleQueryForString().equals("updated")) return "query";
        db.close();
        return databaseList().length==0 ? "ok" : "anonymous";
    }
}
class Factory extends Probe implements SQLiteDatabase.CursorFactory {
    int calls;
    String editTable;
    public Cursor newCursor(SQLiteDatabase db,SQLiteCursorDriver driver,String table,SQLiteQuery query) {
        calls++;
        editTable=table;
        query.bindLong(1,123456789012345L);
        return new SQLiteCursor(driver,table,query);
    }
    String run() {
        SQLiteDatabase db=SQLiteDatabase.create(null);
        Cursor p=db.rawQuery("PRAGMA recursive_triggers = 1",null);
        if(p.getCount()!=0 || p.getColumnCount()!=0 || p.moveToFirst()) return "pragma";
        p.close();
        if(DatabaseUtils.longForQuery(db,"PRAGMA recursive_triggers",null)!=1) return "pragma not applied";
        Cursor c=db.rawQueryWithFactory(this,"SELECT ? AS id, typeof(?1) AS type",new String[0],null,new CancellationSignal());
        if(calls!=1 || !c.moveToFirst() || c.getLong(0)!=123456789012345L || !"integer".equals(c.getString(1))) return "factory";
        c.close();
        db.execSQL("CREATE TABLE test (k INTEGER)");
        db.execSQL("INSERT INTO test VALUES(123456789012345)");
        c=db.queryWithFactory(this,false,"test AS a",new String[]{"a.k"},"a.k=?",null,null,null,null,"1",new CancellationSignal());
        if(calls!=2 || !"test".equals(editTable) || !c.moveToFirst() || c.getLong(0)!=123456789012345L) return "edit table";
        CancellationSignal signal=new CancellationSignal();
        signal.cancel();
        try { db.query(false,"test",null,null,null,null,null,null,null,signal); return "cancel"; }
        catch(OperationCanceledException expected) {}
        c.close(); db.close();
        return "ok";
    }
}
class Transactions extends Probe {
    String run() {
        SQLiteDatabase db=openOrCreateDatabase("tx",MODE_PRIVATE,null);
        db.execSQL("CREATE TABLE t(k INTEGER PRIMARY KEY)");
        db.beginTransactionNonExclusive();
        db.execSQL("INSERT INTO t VALUES (100)");
        db.beginTransaction();
        db.execSQL("INSERT INTO t VALUES (101)");
        db.endTransaction();
        if(!db.inTransaction()) return "nested";
        db.setTransactionSuccessful();
        db.endTransaction();
        if(db.inTransaction() || DatabaseUtils.queryNumEntries(db,"t")!=0) return "rollback";
        db.beginTransaction();
        db.beginTransactionNonExclusive();
        db.execSQL("INSERT INTO t VALUES (200)");
        db.setTransactionSuccessful(); db.endTransaction();
        db.setTransactionSuccessful(); db.endTransaction();
        if(DatabaseUtils.queryNumEntries(db,"t")!=1) return "commit";
        SQLiteDatabase other=SQLiteDatabase.openOrCreateDatabase(getDatabasePath("tx"),null);
        db.beginTransaction();
        db.execSQL("DELETE FROM t");
        try { other.execSQL("DELETE FROM t"); return "missing lock"; } catch(SQLiteDatabaseLockedException expected) {}
        db.close();
        if(DatabaseUtils.queryNumEntries(other,"t")!=1) return "close rollback";
        SQLiteDatabase raw=SQLiteDatabase.openOrCreateDatabase(getDatabasePath("tx"),null);
        raw.execSQL("SAVEPOINT batch");
        raw.execSQL("DELETE FROM t");
        try { other.execSQL("DELETE FROM t"); return "savepoint lock"; } catch(SQLiteDatabaseLockedException expected) {}
        raw.close();
        if(other.inTransaction() || DatabaseUtils.queryNumEntries(other,"t")!=1) return "savepoint rollback";
        other.close();
        SQLiteDatabase ro=SQLiteDatabase.openDatabase(getDatabasePath("tx").getPath(),null,SQLiteDatabase.OPEN_READONLY);
        if(!ro.isReadOnly() || DatabaseUtils.queryNumEntries(ro,"t","k=200")!=1) return "read only";
        try { ro.execSQL("DELETE FROM t"); return "write"; } catch(SQLiteReadOnlyDatabaseException expected) {}
        ro.close();
        if(!deleteDatabase("tx") || deleteDatabase("tx") || databaseList().length!=0) return "delete";
        return "ok";
    }
}
class Values extends Probe {
    String run() {
        SQLiteDatabase db=SQLiteDatabase.create(null);
        db.execSQL("CREATE TABLE t (id INTEGER PRIMARY KEY, title TEXT UNIQUE, enabled INTEGER, bytes BLOB, opt TEXT)");
        String title="value'); DROP TABLE t; --";
        ContentValues v=new ContentValues();
        v.put("id",1L); v.put("title",title); v.put("enabled",true); v.put("bytes",new byte[]{5,4}); v.putNull("opt");
        if(v.isEmpty() || v.size()!=5 || !v.containsKey("opt") || v.getAsByteArray("bytes")[0]!=5 ||
                db.insertOrThrow("t",null,v)!=1) return "insert";
        if(db.insert("t",null,v)!=-1 || db.insertWithOnConflict("t",null,v,SQLiteDatabase.CONFLICT_IGNORE)!=-1) return "conflict";
        ContentValues copy=new ContentValues(v);
        copy.remove("id");
        if(copy.size()!=4 || copy.containsKey("id") || !title.equals(copy.getAsString("title"))) return "copy";
        copy.clear(); copy.put("enabled",0);
        if(db.update("t",copy,"title=?",new String[]{title})!=1) return "update";
        Cursor c=db.query(true,"t",new String[]{"enabled","bytes","opt"},"title=?",new String[]{title},null,null,"id","1");
        if(!c.moveToFirst() || c.getInt(0)!=0 || c.getBlob(1)[1]!=4 || !c.isNull(2)) return "query";
        c.close();
        if(db.delete("t","title=?",new String[]{title})!=1 || DatabaseUtils.queryNumEntries(db,"t")!=0) return "delete";
        db.close();
        return "ok";
    }
}
class Locks extends Probe {
    String run() throws IOException {
        File name=new File(getFilesDir(),"db.lck");
        FileOutputStream stream=new FileOutputStream(name);
        FileChannel a=stream.getChannel();
        FileLock lock=a.lock();
        if(a!=stream.getChannel() || lock.channel()!=a || !lock.isValid() || !a.isOpen() || lock.isShared()) return "lock";
        FileChannel b=new FileOutputStream(name).getChannel();
        try { b.tryLock(); return "overlap"; } catch(OverlappingFileLockException expected) {}
        stream.close();
        if(lock.isValid() || a.isOpen()) return "stream";
        FileLock second=b.tryLock();
        if(!second.isValid()) return "acquire";
        second.release();
        FileLock third=b.lock();
        b.close();
        return !third.isValid() && !b.isOpen() ? "ok" : "close";
    }
}
class Errors extends Probe {
    String run() {
        SQLiteDatabase db=SQLiteDatabase.create(null);
        db.execSQL("CREATE TABLE t (k INTEGER PRIMARY KEY, v TEXT UNIQUE)");
        db.execSQL("INSERT INTO t VALUES(1,'a')");
        try { db.execSQL("INSERT INTO t VALUES(2,'a')"); return "constraint"; }
        catch(SQLiteFullException wrong) { return "subclass"; }
        catch(SQLiteConstraintException expected) {
            if(!expected.getMessage().contains("UNIQUE")) return "constraint detail";
        }
        try { db.execSQL("DELETE FROM t; DELETE FROM t"); return "multiple"; } catch(SQLiteException expected) {}
        if(DatabaseUtils.queryNumEntries(db,"t")!=1) return "multi executed";
        try { db.execSQL("ATTACH DATABASE 'other.db' AS other"); return "attach"; } catch(SQLiteException expected) {}
        try { db.execSQL("VACUUM INTO 'external.db'"); return "external"; } catch(SQLiteException expected) {}
        try { db.compileStatement("SELECT * FROM missing_table"); return "invalid"; } catch(SQLException expected) {}
        SQLiteStatement q=db.compileStatement("SELECT k FROM t WHERE v=?");
        try { q.bindLong(2,0); return "range"; } catch(SQLiteBindOrColumnIndexOutOfRangeException expected) {}
        q.bindString(1,"missing");
        try { q.simpleQueryForLong(); return "done"; } catch(SQLiteDoneException expected) {}
        q.close();
        try { q.execute(); return "closed"; } catch(IllegalStateException expected) {}
        Cursor c=db.rawQuery("SELECT v FROM t",null);
        try { c.getString(0); return "position"; } catch(CursorIndexOutOfBoundsException expected) {}
        c.moveToFirst();
        try { c.getLong(1); return "column"; } catch(IndexOutOfBoundsException expected) {}
        try { c.getColumnIndexOrThrow("bad"); return "absent"; } catch(IllegalArgumentException expected) {}
        c.close();
        db.close();
        try { db.getVersion(); return "getVersion"; } catch(IllegalStateException expected) {}
        try { SQLiteDatabase.openOrCreateDatabase("/elsewhere/probe",null); return "path"; }
        catch(SQLiteCantOpenDatabaseException expected) {}
        return "ok";
    }
}
class Deferred extends Probe {
    String run() {
        SQLiteDatabase db=SQLiteDatabase.create(null);
        db.setForeignKeyConstraintsEnabled(true);
        db.execSQL("CREATE TABLE p(k INTEGER PRIMARY KEY)");
        db.execSQL("CREATE TABLE c(f INTEGER REFERENCES p(k) DEFERRABLE INITIALLY DEFERRED)");
        db.beginTransaction();
        db.execSQL("INSERT INTO c VALUES(123)");
        db.setTransactionSuccessful();
        try { db.endTransaction(); return "commit"; } catch(SQLiteConstraintException expected) {}
        if(db.inTransaction() || DatabaseUtils.queryNumEntries(db,"c")!=0) return "rollback";
        db.beginTransaction();
        db.execSQL("INSERT INTO p VALUES(123)");
        db.execSQL("INSERT INTO c VALUES(123)");
        db.setTransactionSuccessful();
        db.endTransaction();
        db.close(); return "ok";
    }
}
class DeferredHelper extends SQLiteOpenHelper {
    boolean good;
    DeferredHelper(Context c) { super(c,"deferred",null,1); }
    public void onConfigure(SQLiteDatabase db) { db.setForeignKeyConstraintsEnabled(true); }
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE p(k INTEGER PRIMARY KEY)");
        db.execSQL("CREATE TABLE c(f INTEGER REFERENCES p(k) DEFERRABLE INITIALLY DEFERRED)");
        db.execSQL("INSERT INTO c VALUES(1)");
        if(good) db.execSQL("INSERT INTO p VALUES(1)");
    }
    public void onUpgrade(SQLiteDatabase db,int from,int to) { throw new IllegalStateException(); }
}
class DeferredMigration extends Probe {
    String run() {
        DeferredHelper h=new DeferredHelper(this);
        try { h.getWritableDatabase(); return "unexpected commit"; } catch(SQLiteConstraintException expected) {}
        h.good=true;
        SQLiteDatabase db=h.getWritableDatabase();
        if(db.getVersion()!=1 || DatabaseUtils.queryNumEntries(db,"c")!=1) return "retry";
        h.close(); return "ok";
    }
}
class Limits extends Probe {
    String run() {
        SQLiteDatabase db=SQLiteDatabase.create(null);
        CancellationSignal cancel=new CancellationSignal();
        cancel.cancel();
        try { db.rawQuery("SELECT 1",null,cancel); return "canceled"; } catch(OperationCanceledException expected) {}
        try { db.rawQuery("SELECT zeroblob(262145)",null).getCount(); return "blob"; } catch(SQLiteBlobTooBigException expected) {}
        try { db.rawQuery("WITH RECURSIVE a(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM a) SELECT SUM(i) FROM a",null); return "runaway"; }
        catch(OperationCanceledException expected) {}
        try { db.rawQuery("WITH RECURSIVE a(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM a WHERE i<40) SELECT zeroblob(32768) FROM a",null); return "cursor limit"; }
        catch(SQLiteBlobTooBigException expected) {}
        if(db.compileStatement("SELECT 1").simpleQueryForLong()!=1) return "after interrupt";
        db.close();
        return "ok";
    }
}
class Full extends Activity {
    // Filling the volume is an interactive-size transfer. Run it after
    // startup under the ordinary initial window attachment budget.
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new TextView(this) {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                try { setText(Full.this.run()); }
                catch(IOException e) { setText("unexpected I/O failure"); }
            }
        });
    }
    void fill() throws IOException {
        FileOutputStream out=openFileOutput("large",MODE_PRIVATE);
        byte[] block=new byte[32768];
        for(int i=0;i<255;i++) out.write(block);
        out.close();
    }
    String run() throws IOException {
        SQLiteDatabase db=openOrCreateDatabase("data",0,null);
        db.execSQL("CREATE TABLE t(b BLOB)");
        fill();
        try { db.execSQL("INSERT INTO t VALUES(zeroblob(50000))"); return "quota"; }
        catch(SQLiteFullException expected) {}
        if(!db.isOpen() || DatabaseUtils.queryNumEntries(db,"t")!=0) return "after failure";
        deleteFile("large");
        db.beginTransaction();
        db.execSQL("INSERT INTO t VALUES(zeroblob(50000))");
        fill();
        db.setTransactionSuccessful();
        try { db.endTransaction(); return "commit quota"; } catch(SQLiteFullException expected) {}
        if(db.inTransaction() || DatabaseUtils.queryNumEntries(db,"t")!=0) return "commit rollback";
        deleteFile("large");
        db.execSQL("INSERT INTO t VALUES(zeroblob(50000))");
        if(DatabaseUtils.queryNumEntries(db,"t")!=1) return "retry";
        db.close();
        return "ok";
    }
}
class Damaged extends Probe {
    String run() throws IOException {
        File f=getDatabasePath("bad");
        FileOutputStream out=new FileOutputStream(f);
        out.write(new byte[]{1,2,3,4,5}); out.close();
        try { SQLiteDatabase.openDatabase(f.getPath(),null,SQLiteDatabase.OPEN_READONLY); return "accepted"; }
        catch(SQLiteDatabaseCorruptException expected) {}
        return f.length()==5 ? "ok" : "overwritten";
    }
}
class Repair extends Probe implements DatabaseErrorHandler {
    int calls;
    boolean repair;
    public void onCorruption(SQLiteDatabase db) {
        if(db.isOpen() || !db.getPath().equals(getDatabasePath("corrupt").getPath())) throw new IllegalStateException();
        calls++;
        if(repair && !SQLiteDatabase.deleteDatabase(new File(db.getPath()))) throw new IllegalStateException();
    }
    String run() throws IOException {
        File f=getDatabasePath("corrupt");
        FileOutputStream out=new FileOutputStream(f);
        out.write(new byte[]{1,2,3,4,5}); out.close();
        try { SQLiteDatabase.openOrCreateDatabase(f.getPath(),null,this); return "accepted"; }
        catch(SQLiteDatabaseCorruptException expected) {}
        if(calls!=1 || f.length()!=5) return "retry";
        repair=true;
        SQLiteOpenHelper h=new SQLiteOpenHelper(this,"corrupt",null,2,this) {
            public void onCreate(SQLiteDatabase db) { db.execSQL("CREATE TABLE items (name TEXT)"); }
            public void onUpgrade(SQLiteDatabase db,int from,int to) { throw new IllegalStateException(); }
        };
        SQLiteDatabase db=h.getWritableDatabase();
        if(calls!=2 || db.getVersion()!=2 || DatabaseUtils.queryNumEntries(db,"items")!=0) return "replacement";
        h.close();
        return "ok";
    }
}
class Recursive extends Probe {
    String run() {
        SQLiteOpenHelper h=new SQLiteOpenHelper(this,null,null,1) {
            public void onConfigure(SQLiteDatabase db) {
                try { getReadableDatabase(); throw new IllegalArgumentException("recursive"); }
                catch(IllegalStateException expected) {}
                try { close(); throw new IllegalArgumentException("close"); }
                catch(IllegalStateException expected) {}
            }
            public void onCreate(SQLiteDatabase db) { db.execSQL("CREATE TABLE t(k INTEGER PRIMARY KEY)"); }
            public void onUpgrade(SQLiteDatabase db,int from,int to) { throw new IllegalStateException(); }
        };
        SQLiteDatabase db=h.getReadableDatabase();
        if(db.getPageSize()!=4096 || db.setMaximumSize(8193)!=12288 || db.getMaximumSize()!=12288) return "pages";
        db.execSQL("INSERT INTO t VALUES(1)");
        h.close();
        if(DatabaseUtils.queryNumEntries(h.getWritableDatabase(),"t")!=0) return "anonymous lifetime";
        h.close();
        return "ok";
    }
}
class Collect extends Activity implements android.view.View.OnClickListener {
    SQLiteDatabase db;
    SQLiteStatement insert;
    FileLock lock;
    Cursor cursor;
    Button button;
    int count;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button=new Button(this); button.setAllCaps(false);
        button.setOnClickListener(this); setContentView(button);
        try {
            lock=openFileOutput("held",MODE_PRIVATE).getChannel().lock();
            db=openOrCreateDatabase("collect",MODE_PRIVATE,null);
            db.execSQL("CREATE TABLE records (id INTEGER PRIMARY KEY, name TEXT)");
            insert=db.compileStatement("INSERT INTO records(name) VALUES(?)");
            insert.bindString(1,"retained");
            cursor=db.rawQuery("SELECT '雪' AS v, x'00ff' AS b, 81985529216486895 AS n",null);
            if(!cursor.moveToFirst()) throw new IllegalStateException();
            button.setText("ready");
        } catch(IOException e) { button.setText("lock"); }
    }
    public void onClick(android.view.View v) {
        int[] junk=new int[30000];
        junk[0]=++count;
        if(!lock.isValid() || !cursor.getString(0).equals("雪") || cursor.getBlob(1)[1]!=-1 ||
            cursor.getLong(2)!=81985529216486895L || insert.executeInsert()!=junk[0]) throw new IllegalStateException();
        // These unreferenced resources must be collectible on the next turn.
        SQLiteDatabase.create(null).execSQL("CREATE TABLE ephemeral(k LONG)");
        try { openFileOutput("dropped",MODE_PRIVATE).getChannel().lock(); }
        catch(IOException e) { throw new IllegalStateException(); }
        button.setText("ok");
    }
    public void onDestroy() {
        super.onDestroy();
        db.execSQL("INSERT INTO records(name) VALUES('destroyed')");
        cursor.close(); insert.close(); db.close();
    }
}
class Restored extends Probe {
    String run() {
        SQLiteDatabase db=SQLiteDatabase.openDatabase(getDatabasePath("collect").getPath(),null,SQLiteDatabase.OPEN_READONLY);
        if(DatabaseUtils.queryNumEntries(db,"records","name='retained'")!=20) return "rows";
        if(!"destroyed".equals(DatabaseUtils.stringForQuery(db,"SELECT name FROM records WHERE id=21",null))) return "destroy";
        db.close();
        return "ok";
    }
}
@SuppressWarnings("deprecation")
class Schema extends Probe {
    String run() {
        SQLiteDatabase db=SQLiteDatabase.create(null);
        db.execSQL("CREATE TABLE t(k INTEGER PRIMARY KEY)");
        Cursor c=db.rawQuery("SELECT * FROM t",null);
        if(c.getColumnCount()!=1 || c.getCount()!=0) return "initial";
        db.execSQL("ALTER TABLE t ADD COLUMN name TEXT DEFAULT 'guest'");
        db.execSQL("INSERT INTO t(k) VALUES(1)");
        Cursor d=db.rawQuery("SELECT * FROM t",null);
        if(d.getColumnCount()!=2 || !"name".equals(d.getColumnName(1)) ||
                !d.moveToFirst() || !"guest".equals(d.getString(1))) return "metadata";
        d.close();
        db.execSQL("ALTER TABLE t ADD COLUMN value INTEGER DEFAULT 41");
        if(!c.requery() || c.getColumnCount()!=3 || !c.moveToFirst() || c.getInt(2)!=41) return "requery";
        c.close(); db.close();
        return "ok";
    }
}
class Partial extends Probe {
    String run() {
        SQLiteDatabase db=openOrCreateDatabase("partial",0,null);
        db.execSQL("CREATE TABLE t (k INTEGER UNIQUE)");
        try { db.execSQL("INSERT OR FAIL INTO t VALUES (1),(2),(1)"); return "conflict"; }
        catch(SQLiteConstraintException expected) {}
        if(DatabaseUtils.queryNumEntries(db,"t")!=2) return "in memory";
        db.close();
        db=SQLiteDatabase.openDatabase(getDatabasePath("partial").getPath(),null,SQLiteDatabase.OPEN_READONLY);
        if(DatabaseUtils.queryNumEntries(db,"t")!=2) return "persistence";
        db.close();
        return "ok";
    }
}
class Listener extends Probe implements SQLiteTransactionListener {
    SQLiteDatabase db;
    String events="";
    int fail;
    public void onBegin() {
        events+="b";
        if(fail==1) throw new IllegalArgumentException("begin");
    }
    public void onCommit() {
        events+="c";
        if(fail==2) throw new IllegalArgumentException("commit");
    }
    public void onRollback() { events+="r"; }
    String run() {
        db=SQLiteDatabase.create(null);
        db.setPageSize(1024);
        if(db.getPageSize()!=1024) return "page size";
        db.execPerConnectionSQL("PRAGMA foreign_keys = ON",null);
        if(DatabaseUtils.longForQuery(db,"PRAGMA foreign_keys",null)!=1) return "pragma";
        db.execSQL("CREATE TABLE t(k INTEGER PRIMARY KEY)");
        db.validateSql("INSERT INTO t VALUES(1)",null);
        try { db.validateSql("SELECT FROM invalid",null); return "invalid"; } catch(SQLiteException expected) {}
        db.beginTransactionWithListener(this);
        db.execSQL("INSERT INTO t VALUES(1)");
        db.setTransactionSuccessful(); db.endTransaction();
        db.beginTransactionWithListenerNonExclusive(this);
        db.execSQL("INSERT INTO t VALUES(2)"); db.endTransaction();
        if(!events.equals("bcbr")) return "listeners";
        fail=1;
        try { db.beginTransactionWithListener(this); return "onBegin"; }
        catch(IllegalArgumentException expected) {}
        if(db.inTransaction()) return "onBegin rollback";
        fail=2;
        db.beginTransactionWithListener(this);
        db.execSQL("INSERT INTO t VALUES(3)");
        db.setTransactionSuccessful();
        try { db.endTransaction(); return "onCommit"; }
        catch(IllegalArgumentException expected) {}
        if(db.inTransaction() || DatabaseUtils.queryNumEntries(db,"t")!=1) return "onCommit rollback";
        fail=0;
        db.beginTransactionWithListenerReadOnly(this);
        if(DatabaseUtils.queryNumEntries(db,"t")!=1) return "read";
        try { db.execSQL("DELETE FROM t"); return "write"; } catch(SQLiteReadOnlyDatabaseException expected) {}
        db.setTransactionSuccessful(); db.endTransaction();
        db.close();
        return events.equals("bcbrbbcbc") ? "ok" : "callback order";
    }
}
`
let dex
const bundle='example.sqlite'
function task(t,activity,disk) {
  dex??=compileJava(source,31)
  const labels=[], controls=[]
  const guest=openDex(dex,{android:{activity,target:35},bundle,title:'SQLite'},{
    measure:(text,size)=>text.length*size/2,box(){},label:text=>labels.push(text),control:id=>controls.push(id),
  },undefined,undefined,disk)
  t.after(()=>guest.close())
  guest.connectivity(false,false)
  guest.configure(phone,false)
  guest.render()
  return {guest,labels,controls}
}
function launch(t,activity,disk) {
  const {guest,labels}=task(t,activity,disk)
  guest.close()
  return labels.join('')
}

for(const [activity,name] of Object.entries({
  Versions:'invokes downgrade callbacks, reports the real journal mode and supports read-only fallback',
  Listener:'honors read-only transactions and unwinds throwing guest transaction listeners',
  Schema:'reads fresh cursor metadata when SQLite recompiles cached statements after DDL',
  Partial:'persists partial changes that SQLite commits on an OR FAIL conflict',
  Repair:'calls the guest corruption handler once and validates the replacement',
  Recursive:'rejects helper reentry, enforces page limits and closes anonymous databases',
  Errors:'propagates SQL errors, position errors and unsupported file access',
  Deferred:'restores autocommit when a deferred constraint rejects COMMIT',
  DeferredMigration:'cleans up a rejected migration commit and permits retry',
  Limits:'interrupts excessive query work and rejects oversized cursor values',
  Full:'honors the guest volume quota and allows retry after freeing space',
  Damaged:'detects a damaged database through SQLite without overwriting it',
  Typed:'binds exact integers, doubles, UTF-8 strings with NUL, blobs and nulls',
  Factory:'calls a guest CursorFactory, binds its SQLiteQuery and steps resultless PRAGMAs',
  Transactions:'rolls back unsuccessful nested work, commits, locks and reopens read-only',
  Values:'binds ContentValues safely for insert, conflicts, update, query and delete',
  Locks:'enforces whole-file channel locks and releases them on stream or channel close',
})) test('Android SQLite '+name,sdkTest,t=>assert.equal(launch(t,activity),'ok'))

test('SQLiteOpenHelper runs transactional callbacks, rolls back failed upgrades and persists across cold launches',sdkTest,async t=>{
  const app={bundle,revision:'4'.repeat(64)}, profile=crypto.randomUUID(), notices=[]
  const open=(identity=app,scope=profile)=>openDexPreferences(identity,s=>notices.push(s),scope)
  const first=await open()
  assert.equal(launch(t,'Create',first),'configure create open')
  assert.equal(await first.flush(),true)
  assert.equal(launch(t,'Empty',await open(app,crypto.randomUUID())),'ok')
  assert.equal(launch(t,'Empty',await open({...app,revision:'5'.repeat(64)})),'ok')
  const second=await open()
  const image=Buffer.from(second.snapshot)
  const start=image.indexOf('SQLite format 3\0')
  assert.ok(start>0)
  assert.equal(image.readUInt32BE(start+60),1)
  assert.equal(launch(t,'Fail',second),'configure configure upgrade open')
  assert.equal(await second.flush(),true)
  const third=await open()
  const upgraded=Buffer.from(third.snapshot)
  assert.equal(upgraded.readUInt32BE(upgraded.indexOf('SQLite format 3\0')+60),2)
  assert.equal(launch(t,'Reopen',third),'configure open')
  assert.deepEqual(notices,[])
})

test('SQLite resources survive heap compaction, stay private to each VM and remain usable through onDestroy',sdkTest,t=>{
  const disk={save(bytes){this.snapshot=bytes.slice()},invalid(){assert.fail('invalid guest snapshot')}}
  const a=task(t,'Collect',disk), b=task(t,'Collect')
  for(const {guest,labels,controls} of [a,b]){
    assert.deepEqual(labels,['ready'])
    for(let i=0;i<20;i++){
      guest.activate(controls[0])
      labels.length=controls.length=0
      guest.render()
      assert.deepEqual(labels,['ok'])
    }
    guest.destroy()
  }
  assert.equal(launch(t,'Restored',disk),'ok')
})
