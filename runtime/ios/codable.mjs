import { swift, swiftCall, swiftValue } from './swift-wasm.mjs'
import { Collections } from './collections.mjs'

// Model the two words of Foundation.Data. Out-of-line slices keep their
// storage in this simulated process only. This also supports inline literals.
export class Codable extends Collections {
  dataPair(bytes,capacity=bytes.length) {
    if(bytes.length<=14)swift.pack_inline(bytes)
    else this.write(swiftCall(this,swift.prepare_data_storage,bytes.length,capacity),bytes)
    return [swift.cells[360],swift.cells[361]]
  }
  dataBytes(code) {
    if(code===16)return this.read(Number(swift.cells[362]),Number(swift.cells[363]))
    if(code)return swift.bytes.slice(2880,2880+code-1)
    throw new Error('Unsupported Foundation.Data storage')
  }
  data(a=this.reg(0),b=this.reg(1)) {
    return this.dataBytes(swiftCall(this,swift.unpack_data,a,b))
  }
  encodable(value,meta,witness) {
    return swiftValue({guest:this},swift.encode_at,value,meta,witness??0)
  }
  codingKeys(meta) {return swiftValue(this,swift.coding_keys,meta)}
  encodingContainer(output,meta) {
    return swiftCall({guest:this,value:output},swift.coding_container,meta,true)
  }
  decodingError() {
    this.reg(21,this.object('DecodingError'))
  }
  decode(value,meta,witness,out,snake=false) {
    return swiftCall({guest:this,value,snake},swift.decode_at,out,meta,witness??0)
  }
  decodingContainer(input,snake,meta) {
    return swiftCall({guest:this,value:input,snake},swift.coding_container,meta,false)
  }
}
