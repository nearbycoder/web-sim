import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source=`
import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.util.Rational;
import android.widget.TextView;

abstract class Screen extends Activity {
    abstract String probe();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView out = new TextView(this);
        out.setText(probe());
        setContentView(out);
    }
}
class Values extends Screen {
    String probe() {
        String out="";
        for(Rational r:new Rational[]{new Rational(32,18),new Rational(9,-6),new Rational(-8,-4),
            new Rational(0,7),new Rational(0,0),new Rational(-1,0),new Rational(7,0)}) {
            out+=r.toString()+":"+(r.isFinite()?"finite":r.isInfinite()?"infinite":r.isNaN()?"nan":"?")+" ";
        }
        Number value = new Rational(-9,6);
        return out+value.doubleValue()+"/"+value.floatValue()+"/"
            +new Rational(9,6).equals(new Rational(3,2))+"/"+new Rational(0,-9).isZero();
    }
}
class Snapshots extends Screen {
    String probe() {
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder();
        PictureInPictureParams first = b.build();
        PictureInPictureParams video = b.setAspectRatio(new Rational(32,18))
            .setAutoEnterEnabled(true).setSeamlessResizeEnabled(false).build();
        PictureInPictureParams next = b.setAspectRatio(new Rational(1,1)).setAutoEnterEnabled(false).build();
        PictureInPictureParams copy = new PictureInPictureParams.Builder(video).setSeamlessResizeEnabled(true).build();
        return (first.getAspectRatio()==null)+"/"+first.isAutoEnterEnabled()+"/"+first.isSeamlessResizeEnabled()+" "
          +video.getAspectRatio().getNumerator()+":"+video.getAspectRatio().getDenominator()+"/"
          +video.isAutoEnterEnabled()+"/"+video.isSeamlessResizeEnabled()+" "
          +next.getAspectRatio().toString()+"/"+next.isAutoEnterEnabled()+" "
          +copy.getAspectRatio().toString()+"/"+copy.isAutoEnterEnabled()+"/"+copy.isSeamlessResizeEnabled();
    }
}
class Availability extends Screen {
    @SuppressWarnings("deprecation")
    String probe() {
        PictureInPictureParams p = new PictureInPictureParams.Builder()
            .setAspectRatio(new Rational(16,9)).setAutoEnterEnabled(true).setSeamlessResizeEnabled(true).build();
        boolean available = getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
        setPictureInPictureParams(p);
        boolean before = isInPictureInPictureMode();
        boolean entered = enterPictureInPictureMode(p);
        enterPictureInPictureMode();
        return available+"/"+before+"/"+entered+"/"+isInPictureInPictureMode();
    }
}
class Unsupported extends Screen {
    String probe() {
        new PictureInPictureParams.Builder().setExpandedAspectRatio(new Rational(4,1));
        return "unsupported";
    }
}
`
let dex
function inspect(t,activity) {
  const app = runtime(dex ??= compileJava(source,26),activity)
  t.after(()=>app.guest.close())
  return app.draw()
}
test('Rational retains signed, reduced aspect ratios and special values',sdkTest,t=>{
  assert.deepEqual(inspect(t,'Values'),[
    '16/9:finite -3/2:finite 2/1:finite 0/1:finite NaN:nan -Infinity:infinite Infinity:infinite -1.5/-1.5/true/true',
  ])
})
test('Picture-in-picture builders retain independent aspect ratio and resize snapshots',sdkTest,t=>{
  assert.deepEqual(inspect(t,'Snapshots'),['true/false/true 16:9/true/false 1/1/false 16/9/true/true'])
})
test('Activity accepts display preferences while picture-in-picture remains unavailable',sdkTest,t=>{
  assert.deepEqual(inspect(t,'Availability'),['false/false/false/false'])
  assert.throws(()=>inspect(t,'Unsupported'),/Unsupported Android method/)
})
