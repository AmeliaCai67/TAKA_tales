import { applyRuby, type PinyinAnnotation } from './ruby-text';

/** Optional authored copy follows the same <field>/<field>Pinyin convention
 * in every plugin. Missing or unreviewed annotations remain ordinary text. */
export function setAuthoredText(el:HTMLElement,source:object,key:string,fallback:string,annotate=true):void {
    const record=source as Record<string,unknown>;
    const text=typeof record[key]==='string'?record[key] as string:fallback;
    el.textContent=text;
    const ann=record[key+'Pinyin'] as PinyinAnnotation | undefined;
    if(annotate&&ann&&Array.isArray(ann.pinyin)&&typeof ann.reviewed==='boolean')applyRuby(el,text,ann,key);
    if(el.matches('button,[role="button"]'))el.setAttribute('aria-label',text);
}
