var r=Object.create;var p=Object.defineProperty;var b=Object.getOwnPropertyDescriptor;var h=Object.getOwnPropertyNames;var u=Object.getPrototypeOf,y=Object.prototype.hasOwnProperty;var k=(a,e,t)=>()=>{if(t)throw t[0];try{return a&&(e=a(a=0)),e}catch(l){throw t=[l],l}};var g=(a,e)=>()=>{try{return e||a((e={exports:{}}).exports,e),e.exports}catch(t){throw e=0,t}},R=(a,e)=>{for(var t in e)p(a,t,{get:e[t],enumerable:!0})},x=(a,e,t,l)=>{if(e&&typeof e=="object"||typeof e=="function")for(let c of h(e))!y.call(a,c)&&c!==t&&p(a,c,{get:()=>e[c],enumerable:!(l=b(e,c))||l.enumerable});return a};var m=(a,e,t)=>(t=a!=null?r(u(a)):{},x(e||!a||!a.__esModule?p(t,"default",{value:a,enumerable:!0}):t,a));var w=Uint8Array.fromBase64||(()=>{for(var a=new Uint8Array(128),e=0;e<64;e++)a[e<26?e+65:e<52?e+71:e<62?e-4:e*4-205]=e;return t=>{for(var l=t.length,c=new Uint8Array((l-(t[l-1]=="=")-(t[l-2]=="="))*3/4|0),d=0,o=0;d<l;){var n=a[t.charCodeAt(d++)],f=a[t.charCodeAt(d++)],s=a[t.charCodeAt(d++)],i=a[t.charCodeAt(d++)];c[o++]=n<<2|f>>4,c[o++]=f<<4|s>>2,c[o++]=s<<6|i}return c}})();var L,A=k(()=>{L=[{key:"daylight",file:"Daylight.ipa",label:"Daylight",sha256:"af7f136d8301c851853bd367394e6bd62165f45a5d1f809cb3167ed1dd065fcd",icon:"CloudSun",color:"sky",test:`tap "Switch to Celsius"
expect "20\xB0"
tap "Switch to Fahrenheit"
expect "68\xB0"`},{key:"focus",file:"FocusDial.apk",label:"Focus Dial",sha256:"f080169d892c9c22311fdb562ea1af6981f1d994e41b11964251b8439e56d0c4",icon:"Timer",color:"lime",test:`tap "Reset"
tap "Start"
expect "Pause"
tap "Reset"`},{key:"ios-tally",file:"Tally.ipa",label:"Tally",sha256:"9e3df0d90fcd2256b422b0f12a91bd440df4fa8f3379f3119588f019f47e40fe",icon:"Plus",color:"violet",test:`tap "Reset"
tap "Add one"
expect "Tap recorded"`},{key:"android-tally",file:"Tally.apk",label:"Tally",sha256:"a374d07091cdb048a4e57d2160cf95dade5ae2abdb0bff22ccc2124ea06319b5",icon:"Plus",color:"blue",test:`tap "Reset"
tap "Add one"
expect "Tap recorded"`},{key:"touch",file:"TouchLab.apk",label:"Touch Lab",sha256:"814a80fff7b2f151b21a733d73c55457f43b3b597bccd5bdaa475aa54d203e7e",icon:"Fingerprint",color:"coral",test:`tap "Tap or hold"
expect "Tapped"
swipe .2 .4 .8 .4
expect "Released"
expect "Right"`},{key:"alerts",file:"LocalAlerts.apk",label:"Local alerts",sha256:"de1672131453fa30a390070fe280e094cf29931576df526552915359c25ac9d1",icon:"BellRing",color:"gold",test:`# Allow simulated alerts
restart
tap "Enable alerts"
expect "Alert posted"
tap "Alert posted"
expect "Alert updated"
tap "Alert updated"
expect "Alert removed"`}]});export{g as a,R as b,m as c,w as d,A as e,L as f};
