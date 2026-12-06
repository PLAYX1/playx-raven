(function(){"use strict";
var w=window,O=Object,def=O.defineProperty,gopd=O.getOwnPropertyDescriptor,create=O.create,apply=w.Reflect.apply,TE=w.TypeError,Str=w.String,U;
function pin(o,k,v){var d=create(null);d.value=v;d.writable=false;d.enumerable=false;d.configurable=false;
try{def(o,k,d);if(o[k]===v)return}catch(e){}
try{delete o[k]}catch(e){}
try{d.configurable=true;def(o,k,d)}catch(e){}
try{if(o[k]!==v)o[k]=v}catch(e){}}
var kill=["RTCPeerConnection","webkitRTCPeerConnection","mozRTCPeerConnection","RTCDataChannel","RTCSessionDescription","mozRTCSessionDescription","RTCIceCandidate","mozRTCIceCandidate","RTCIceTransport","RTCDtlsTransport","RTCSctpTransport","RTCCertificate","WebTransport"],i,ns;
try{ns=O.getOwnPropertyNames(w);for(i=0;i<ns.length;i++)if(/^(webkit|moz|ms)?RTC/.test(ns[i]))kill.push(ns[i])}catch(e){}
for(i=0;i<kill.length;i++)pin(w,kill[i],U);
var nav=w.navigator,NP=w.Navigator&&w.Navigator.prototype,mk=["mediaDevices","getUserMedia","webkitGetUserMedia","mozGetUserMedia"];
for(i=0;i<mk.length;i++){if(NP)pin(NP,mk[i],U);if(nav)pin(nav,mk[i],U)}
var MD=w.MediaDevices&&w.MediaDevices.prototype,deny=function(){return w.Promise.reject(new TE("blocked"))},mm=["getUserMedia","getDisplayMedia","enumerateDevices","selectAudioOutput"];
if(MD)for(i=0;i<mm.length;i++)pin(MD,mm[i],deny);
var D=w.document,EP=w.Element.prototype,DP=w.Document.prototype,NO=w.Node.prototype,
qD=DP.querySelectorAll,qF=w.DocumentFragment.prototype.querySelectorAll,item=w.NodeList.prototype.item,rmChild=NO.removeChild,
parentOf=gopd(NO,"parentNode").get,rootOf=gopd(DP,"documentElement").get,
SEL="iframe,frame,object,embed,fencedframe,portal",roots=create(null),nroots=0,
seen=new w.WeakSet(),has=w.WeakSet.prototype.has,add=w.WeakSet.prototype.add,
MO=w.MutationObserver,observe=MO.prototype.observe,opts=create(null);
opts.childList=true;opts.subtree=true;
function nuke(){try{var e=apply(rootOf,D,[]);if(e)apply(rmChild,D,[e])}catch(x){}}
function sweep(root,q){var l=apply(q,root,[SEL]),n,p,j;for(j=0;(n=apply(item,l,[j]));j++){p=apply(parentOf,n,[]);if(p)apply(rmChild,p,[n])}}
function all(){try{sweep(D,qD);for(var j=0;j<nroots;j++)sweep(roots[j],qF)}catch(e){nuke()}}
var mo=new MO(all);
apply(observe,mo,[D,opts]);
function watch(r){if(!r)return;try{if(apply(has,seen,[r]))return;apply(add,seen,[r]);roots[nroots++]=r;apply(observe,mo,[r,opts]);sweep(r,qF)}catch(e){nuke()}}
var as=EP.attachShadow;
if(as)pin(EP,"attachShadow",function(init){var o=init,ks,j,v;if(init&&typeof init==="object"){o=create(null);ks=["mode","delegatesFocus","slotAssignment","serializable","customElementRegistry"];for(j=0;j<5;j++){v=init[ks[j]];if(v!==U)o[ks[j]]=v}o.clonable=false}var r=apply(as,this,[o]);watch(r);return r});
function wrapGet(p,k){try{var d=gopd(p,k);if(!d||!d.get)return;var g=d.get,nd=create(null);nd.get=function(){var r=apply(g,this,[]);watch(r);return r};nd.enumerable=!!d.enumerable;nd.configurable=false;def(p,k,nd)}catch(e){}}
wrapGet(EP,"shadowRoot");
if(w.ElementInternals)wrapGet(w.ElementInternals.prototype,"shadowRoot");
pin(EP,"setHTMLUnsafe",U);pin(EP,"createShadowRoot",U);pin(EP,"webkitCreateShadowRoot",U);
if(w.ShadowRoot)pin(w.ShadowRoot.prototype,"setHTMLUnsafe",U);
pin(w.Document,"parseHTMLUnsafe",U);
var dp=w.DOMParser&&w.DOMParser.prototype,pf=dp&&dp.parseFromString;
if(pf)pin(dp,"parseFromString",function(s,t){return apply(pf,this,[s,t])});
var lower=Str.prototype.toLowerCase,idx=Str.prototype.indexOf,cut=Str.prototype.slice,WORD="shadowroot",tail="";
function wrapWrite(k,line){var p=D,f;while(p&&!gopd(p,k))p=O.getPrototypeOf(p);f=p&&p[k];if(typeof f!=="function")return;
pin(p,k,function(){var s="",j,t,bad;for(j=0;j<arguments.length;j++)s+=Str(arguments[j]);
t=apply(lower,tail+s,[]);bad=apply(idx,t,[WORD])>=0;
if(!line)for(j=3;j<10&&!bad;j++)bad=apply(cut,t,[-j])===apply(cut,WORD,[0,j]);
if(bad){tail="";throw new TE("blocked")}
tail=line?"":apply(cut,t,[-9]);
return apply(f,this,[s])})}
wrapWrite("write",false);wrapWrite("writeln",true);
})();