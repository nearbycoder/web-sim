export const byId = <T extends HTMLElement=HTMLElement>(id:string) => document.getElementById(id) as T
export const button = (id:string) => byId<HTMLButtonElement>(id)
export const nodes = <T extends Element=HTMLElement>(selector:string) => document.querySelectorAll<T>(selector)
export function tag<T extends keyof HTMLElementTagNameMap>(name:T, text?:string, className?:string) {
  const el=document.createElement(name)
  if(text!==undefined)el.textContent=text
  if(className)el.className=className
  return el
}
export function icon(key:string) {
  const template=byId<HTMLTemplateElement>('icons')
  return template.content.querySelector('svg[data-icon="'+key+'"]')!.cloneNode(true)
}
export function titled(el:HTMLElement,label:string) {
  el.title=label
  el.setAttribute('aria-label',label)
}
export function download(file:string,url:string) {
  const a=tag('a')
  a.href=url
  a.download=file
  document.body.append(a)
  a.click()
  a.remove()
}
export function message(error:unknown) {
  return error instanceof Error?error.message:'This action could not be completed.'
}
