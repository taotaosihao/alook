export type Locale = "en" | "zh"

export type LocaleMode = "system" | Locale

export const LOCALE_STORAGE_KEY = "alook-locale"
export const LOCALE_ATTR = "data-alook-locale"
export const LOCALE_CHANGE_EVENT = "alook:locale-change"

export const localeBootstrapScript = `(function(){try{var m=localStorage.getItem(${JSON.stringify(LOCALE_STORAGE_KEY)});var l=(m==="zh"||m==="en")?m:((navigator.language||"").toLowerCase().indexOf("zh")===0?"zh":"en");document.documentElement.setAttribute(${JSON.stringify(LOCALE_ATTR)},l);document.documentElement.lang=l==="zh"?"zh-CN":"en";}catch(e){}})();`
