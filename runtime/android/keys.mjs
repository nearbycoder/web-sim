// JCA key encodings belong to the guest. Web Crypto supplies the randomness
// and all private-key operations. No host credentials, trusted issuers or
// shared key cache are accessible from this task.
import { md5 } from '@noble/hashes/legacy.js'
import makeCryptoCore from '../wasm/crypto-core.mjs'

const cryptoCore = makeCryptoCore({})
const CORE_DIGEST_LEN = { sha1: 20, sha256: 32 }

function coreDigest(alg, bytes) {
  const outLen = CORE_DIGEST_LEN[alg]
  const ws = cryptoCore.bytes
  const outOff = bytes.length
  const total = outOff + outLen
  if (!Number.isSafeInteger(total) || total > ws.length) throw new Error('Invalid Android digest request.')
  ws.set(bytes, 0)
  try {
    const n = cryptoCore[alg](0, bytes.length, outOff)
    if (n !== outLen) throw new Error('Invalid Android digest request.')
    return ws.slice(outOff, outOff + n)
  } finally {
    ws.fill(0, 0, total)
  }
}

const rsa = {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}
export function androidKeys(oil, dispatch) {
  const subtle = globalThis.crypto?.subtle
  if (subtle) oil.bind_key_provider()
  const pending = new Map()
  const forget = bytes => { for (const array of bytes) array.fill(0) }

  async function generate(bits) {
    const pair = await subtle.generateKey({
      ...rsa, modulusLength:bits, publicExponent:new Uint8Array([1,0,1]),
    },true,['sign','verify'])
    const pub = await subtle.exportKey('spki',pair.publicKey)
    const key = await subtle.exportKey('pkcs8',pair.privateKey)
    return [new Uint8Array(pub),new Uint8Array(key)]
  }

  async function sign(keyAt, keyLength, at, length) {
    // Snapshot both packed inputs before suspension can relocate the heap.
    const bytes = oil.bytes
    if (keyAt<=0 || keyLength<=0 || keyLength>4096 || keyAt+keyLength>bytes.length ||
        at<0 || length<0 || length>262144 || at+length>bytes.length) throw new Error('Invalid Android signing request.')
    const der = bytes.slice(keyAt,keyAt+keyLength)
    const message = bytes.slice(at,at+length)
    try {
      const key = await subtle.importKey('pkcs8',der,rsa,false,['sign'])
      const signature = await subtle.sign(rsa,key,message)
      return [new Uint8Array(signature),new Uint8Array()]
    } finally {
      der.fill(0)
      message.fill(0)
    }
  }

  function digestInput(at, length) {
    const bytes = oil.bytes
    if (at<0 || length<0 || length>262144 || at+length>bytes.length) throw new Error('Invalid Android digest request.')
    return bytes.subarray(at,at+length)
  }

  async function digest(at, length) {
    const hash = await subtle.digest('SHA-256',digestInput(at,length))
    return [new Uint8Array(hash),new Uint8Array()]
  }

  async function parseCertificate(at, length) {
    // Parse precisely one bounded DER certificate. This operation supplies
    // an immutable encoding only. It confers no trust or verification.
    const bytes = oil.bytes
    if (at<=0 || length<=0 || length>16384 || at+length>bytes.length) throw new Error('Invalid Android certificate request.')
    const der = bytes.slice(at,at+length)
    const [{ AsnParser, AsnSerializer }, { Certificate }] = await Promise.all([
      import('@peculiar/asn1-schema'), import('@peculiar/asn1-x509'),
    ])
    const cert = AsnParser.parse(der,Certificate,{berOptions:{
      encodingRules:'DER',requireFullInput:true,maxDepth:32,maxNodes:2048,maxContentLength:16384,
    }})
    const encoded = new Uint8Array(AsnSerializer.serialize(cert))
    if (!cert.signatureValue.byteLength || encoded.length!==der.length || !encoded.every((b,i)=>der[i]===b)) {
      throw new Error('Invalid Android X.509 encoding.')
    }
    return [encoded,new Uint8Array()]
  }

  function deliver(id,bytes) {
    if (!pending.has(id)) { forget(bytes); return }
    pending.set(id,bytes)
    dispatch(()=>{
      if (!pending.delete(id)) return false
      try {
        oil.key_result(id,...bytes)
        return true
      } finally { forget(bytes) }
    })
  }
  return {
    request(id,bits,keyAt,keyLength,at,length) {
      if (!subtle || pending.has(id) || ![0,2048,3072,4096].includes(bits)) throw new Error('Invalid Android key request.')
      pending.set(id,[])
      const result = bits ? generate(bits) : sign(keyAt,keyLength,at,length)
      result.then(bytes=>deliver(id,bytes),()=>deliver(id,[new Uint8Array(),new Uint8Array()]))
    },
    requestDigest(id,at,length,arrayType,width) {
      if (!subtle || pending.has(id)) throw new Error('Invalid Android digest request.')
      // Main-looper digests return a fresh byte[] before Java resumes.
      // SHA-256 on worker threads still uses asynchronous Web Crypto.
      if (id === 0) {
        const hash = width === 16 ? md5
          : width === 20 ? bytes => coreDigest('sha1', bytes)
          : width === 32 ? bytes => coreDigest('sha256', bytes)
          : undefined
        if (!hash) throw new Error('Invalid Android digest size.')
        return oil.import_der(arrayType,hash(digestInput(at,length)))
      }
      if (width !== 32) throw new Error('Invalid Android worker digest size.')
      pending.set(id,[])
      digest(at,length).then(bytes=>deliver(id,bytes),()=>deliver(id,[new Uint8Array(),new Uint8Array()]))
      return 0
    },
    requestCertificate(id,at,length) {
      if (pending.has(id)) throw new Error('Duplicate Android certificate request.')
      pending.set(id,[])
      parseCertificate(at,length).then(bytes=>deliver(id,bytes),()=>deliver(id,[new Uint8Array(),new Uint8Array()]))
    },
    close() {
      for (const bytes of pending.values()) forget(bytes)
      pending.clear()
    },
  }
}
