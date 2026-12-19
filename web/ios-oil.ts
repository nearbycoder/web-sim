// Oil represents logical points as signed thousandths. Keep quantization at
// the Canvas and event boundaries so the same units serve every display.
export const fixed=(value:number)=>Math.round(value*1000)
export const points=(value:number)=>value/1000
