import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Also runnable under read-only node --permission with this SDK 35 probe
// compiled ahead of time. No host dictionary, model or clipboard is used.
const prebuilt = process.env.WEB_SIM_TEST_SELECTION_DEX
const source = String.raw`
import android.app.Activity;
import android.content.Context;
import android.os.Bundle;
import android.os.LocaleList;
import android.view.textclassifier.*;
import android.widget.TextView;
import java.lang.Character.UnicodeBlock;

class Blocks extends Activity {
  String check() {
    Character.Subset latin = UnicodeBlock.of('A');
    if (latin != UnicodeBlock.BASIC_LATIN || !"BASIC_LATIN".equals(latin.toString())) return "Latin";
    if (UnicodeBlock.of(0x7f) != latin || UnicodeBlock.of(0x80) != UnicodeBlock.LATIN_1_SUPPLEMENT) return "boundary";
    if (UnicodeBlock.of('あ') != UnicodeBlock.HIRAGANA || UnicodeBlock.of('ア') != UnicodeBlock.KATAKANA) return "kana";
    if (UnicodeBlock.of(0x1f600) != UnicodeBlock.EMOTICONS || UnicodeBlock.of(0x20000) != UnicodeBlock.CJK_UNIFIED_IDEOGRAPHS_EXTENSION_B) return "supplementary";
    if (UnicodeBlock.of(0x2fe0) != null || UnicodeBlock.of(0x10ffff) != UnicodeBlock.SUPPLEMENTARY_PRIVATE_USE_AREA_B) return "gap";
    if (UnicodeBlock.of(0xd800) != UnicodeBlock.HIGH_SURROGATES || UnicodeBlock.of(0xdc00) != UnicodeBlock.LOW_SURROGATES) return "surrogates";
    if (UnicodeBlock.forName("Basic Latin") != latin || UnicodeBlock.forName("katakana") != UnicodeBlock.KATAKANA) return "names";
    if (UnicodeBlock.forName("Latin-1Supplement") != UnicodeBlock.LATIN_1_SUPPLEMENT ||
        UnicodeBlock.forName("Latin_extended_b") != UnicodeBlock.of(0x180)) return "hyphens";
    if (UnicodeBlock.forName("Greek and Coptic") != UnicodeBlock.GREEK ||
        UnicodeBlock.forName("CyrillicSupplement") != UnicodeBlock.CYRILLIC_SUPPLEMENTARY ||
        UnicodeBlock.forName("Combining Diacritical Marks for Symbols") != UnicodeBlock.COMBINING_MARKS_FOR_SYMBOLS ||
        UnicodeBlock.forName("surrogates_area") != UnicodeBlock.SURROGATES_AREA) return "aliases";
    try { UnicodeBlock.of(-1); return "negative"; } catch (IllegalArgumentException expected) {}
    try { UnicodeBlock.of(0x110000); return "too large"; } catch (IllegalArgumentException expected) {}
    try { UnicodeBlock.forName("unknown"); return "unknown"; } catch (IllegalArgumentException expected) {}
    try { UnicodeBlock.forName("Basic-Latin"); return "punctuation"; } catch (IllegalArgumentException expected) {}
    try { UnicodeBlock.forName("Latin1Supplement"); return "missing hyphen"; } catch (IllegalArgumentException expected) {}
    try { UnicodeBlock.forName(null); return "null name"; } catch (NullPointerException expected) {}
    return "blocks";
  }
  public void onCreate(Bundle state) {
    super.onCreate(state);
    TextView view = new TextView(this);
    view.setText(check());
    setContentView(view);
  }
}

class Selection extends Activity {
  String check() {
    TextClassificationManager manager = getSystemService(TextClassificationManager.class);
    if (manager == null || manager != getSystemService(Context.TEXT_CLASSIFICATION_SERVICE)) return "service";
    TextClassificationContext.Builder context = new TextClassificationContext.Builder(getPackageName(), "edittext");
    TextClassificationContext info = context.setWidgetVersion("1").build();
    context.setWidgetVersion("2");
    if (!"1".equals(info.getWidgetVersion()) || !"edittext".equals(info.getWidgetType()) ||
        !getPackageName().equals(info.getPackageName())) return "context";
    TextClassifier classifier = manager.createTextClassificationSession(info);
    if (manager.getTextClassifier() != TextClassifier.NO_OP) return "default";
    manager.setTextClassifier(classifier);
    if (manager.getTextClassifier()!=classifier) return "override";
    manager.setTextClassifier(null);
    LocaleList locales = LocaleList.getDefault();
    Bundle extras = new Bundle();
    extras.putString("hint","moon");
    StringBuilder text = new StringBuilder("🌕 moon");
    TextSelection.Request.Builder builder = new TextSelection.Request.Builder(text,3,7);
    TextSelection.Request request = builder.setDefaultLocales(locales).setIncludeTextClassification(true).setExtras(extras).build();
    builder.setDefaultLocales(null).setIncludeTextClassification(false).setExtras(null);
    text.append("!");
    if (!request.shouldIncludeTextClassification() || request.getDefaultLocales() != locales || !"moon".equals(request.getExtras().getString("hint")) ||
        !"🌕 moon".equals(request.getText().toString()) || request.getStartIndex()!=3 || request.getEndIndex()!=7) return "selection request";
    TextSelection selection = classifier.suggestSelection(request);
    if (selection.getSelectionStartIndex()!=3 || selection.getSelectionEndIndex()!=7 ||
        selection.getEntityCount()!=0 || selection.getTextClassification()!=null) return "range";
    try { selection.getEntity(0); return "entity"; } catch (IndexOutOfBoundsException expected) {}
    TextClassification.Request query = new TextClassification.Request.Builder(request.getText(),3,7)
        .setDefaultLocales(locales).build();
    if (query.getStartIndex()!=3 || query.getEndIndex()!=7 || query.getDefaultLocales()!=locales ||
        query.getText().length()!=7 || query.getExtras()==null) return "classification request";
    TextClassification result = classifier.classifyText(query);
    if (!result.getActions().isEmpty() || result.getEntityCount()!=0 || result.getText()!=null ||
        result.getConfidenceScore("url")!=0f || result.getIntent()!=null) return "classification";
    TextSelection direct = classifier.suggestSelection("a b",2,3,null);
    if (direct.getSelectionStartIndex()!=2 || direct.getSelectionEndIndex()!=3 ||
        classifier.classifyText("a b",2,3,locales).getEntityCount()!=0) return "direct";
    if (classifier.isDestroyed()) return "active";
    classifier.destroy();
    TextClassifier.NO_OP.destroy();
    if (!classifier.isDestroyed() || manager.getTextClassifier().isDestroyed() || TextClassifier.NO_OP.isDestroyed()) return "destroy";
    try { classifier.suggestSelection(request); return "reuse"; } catch (IllegalStateException expected) {}
    try { manager.createTextClassificationSession(null); return "null context"; } catch (NullPointerException expected) {}
    try { TextClassifier.NO_OP.suggestSelection("a",-1,1,null); return "before start"; } catch (IllegalArgumentException expected) {}
    try { new TextSelection.Request.Builder("a",1,1); return "empty"; } catch (IllegalArgumentException expected) {}
    try { new TextClassification.Request.Builder("a",0,2); return "past end"; } catch (IllegalArgumentException expected) {}
    try { new TextClassification.Request.Builder(null,0,1); return "null"; } catch (NullPointerException expected) {}
    return "selection";
  }
  public void onCreate(Bundle state) {
    super.onCreate(state);
    TextView view = new TextView(this);
    view.setText(check());
    setContentView(view);
  }
}
`
let dex
for (const [activity, expected] of [['Blocks','blocks'],['Selection','selection']]) {
  test('Android text selection · '+activity,prebuilt ? {} : sdkTest,()=>{
    dex ??= prebuilt ? new Uint8Array(readFileSync(prebuilt)) : compileJava(source,28)
    const {guest,draw} = runtime(dex,activity)
    try { assert.deepEqual(draw(),[expected]) }
    finally { guest.close() }
  })
}
