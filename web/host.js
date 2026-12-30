import * as React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import * as Lucide from 'lucide-react'

const loadedVersions = new Map()
const inflight = new Map()

function extractComponent(mod) {
  if (!mod) return null
  if (typeof mod === 'function') return mod
  if (typeof mod === 'object') {
    if (typeof mod.default === 'function') return mod.default
    if (mod.default && typeof mod.default === 'object') {
      if (typeof mod.default.default === 'function') return mod.default.default
      if (mod.default.$$typeof) return mod.default
    }
    if (mod.$$typeof) return mod
  }
  return null
}

function escapeAttr(id) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(id)
  return String(id).replace(/[^a-zA-Z0-9_-]/g, '')
}

function ensureCssLink(id, version) {
  if (typeof document === 'undefined') return
  const selector = `link[data-openlife-ext-css="${escapeAttr(id)}"]`
  const existing = document.head.querySelector(selector)
  if (existing && existing.dataset.version === version) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = `/ext/${encodeURIComponent(id)}/page.css?v=${encodeURIComponent(version)}`
  link.dataset.openlifeExtCss = id
  link.dataset.version = version
  if (existing) {
    link.addEventListener('load', () => existing.remove(), { once: true })
    link.addEventListener('error', () => existing.remove(), { once: true })
  }
  document.head.appendChild(link)
}

function ensurePreviewCss(id, css) {
  if (!css || typeof document === 'undefined') return
  const selector = `style[data-openlife-ext-preview="${escapeAttr(id)}"]`
  if (document.head.querySelector(selector)) return
  const style = document.createElement('style')
  style.dataset.openlifeExtPreview = id
  style.textContent = String(css)
  document.head.appendChild(style)
}

export function initExtensionHost(uiApi) {
  if (typeof window === 'undefined') return null
  const host = Object.freeze({
    React,
    jsxRuntime,
    Lucide,
    ui: Object.freeze({ ...uiApi }),
  })
  window.__OPENLIFE_HOST__ = host
  window.__OPENLIFE_EXT_MODULES__ = window.__OPENLIFE_EXT_MODULES__ || {}
  window.__OPENLIFE_REGISTER_EXT__ = (id, mod) => {
    if (!id || typeof id !== 'string') return
    window.__OPENLIFE_EXT_MODULES__[id] = mod
  }
  return host
}

export async function loadExtensionModule(ext) {
  if (!ext || !ext.id) throw new Error('无效的扩展页面配置')
  const id = String(ext.id)
  const version = String(ext.version || '1')

  // Sandbox preview mode: load pre-registered extension directly without network fetch.
  const previewMap = typeof window !== 'undefined' ? window.__OPENLIFE_PREVIEW_EXTS__ : null
  if (previewMap && Object.prototype.hasOwnProperty.call(previewMap, id)) {
    const entry = previewMap[id]
    if (entry && typeof entry === 'object' && entry.css && !entry.inlined) {
      ensurePreviewCss(id, entry.css)
    }
    const comp = extractComponent(
      (entry && typeof entry === 'object' ? entry.component || entry.mod : entry) ||
        window.__OPENLIFE_EXT_MODULES__?.[id],
    )
    if (!comp) throw new Error(`预览模式下扩展「${ext.title || id}」未注册有效页面组件`)
    return comp
  }

  if (ext.hasCss) ensureCssLink(id, version)

  if (loadedVersions.get(id) === version) {
    const cached = extractComponent(window.__OPENLIFE_EXT_MODULES__?.[id])
    if (cached) return cached
  }

  // Fallback for already-registered modules when running inside read-only preview.
  if (window.__OPENLIFE_HOST__?.ui?.token === 'preview') {
    const preloaded = extractComponent(window.__OPENLIFE_EXT_MODULES__?.[id])
    if (preloaded) return preloaded
    throw new Error(`预览模式下扩展「${ext.title || id}」尚未加载`)
  }

  const key = `${id}@${version}`
  if (inflight.has(key)) return inflight.get(key)

  const promise = new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('当前环境不支持动态加载扩展脚本'))
      return
    }
    const selector = `script[data-openlife-ext-js="${escapeAttr(id)}"]`
    const oldScript = document.head.querySelector(selector)
    if (oldScript) oldScript.remove()
    if (window.__OPENLIFE_EXT_MODULES__ && loadedVersions.get(id) !== version) {
      delete window.__OPENLIFE_EXT_MODULES__[id]
    }
    const script = document.createElement('script')
    script.src = `/ext/${encodeURIComponent(id)}/page.js?v=${encodeURIComponent(version)}`
    script.async = true
    script.dataset.openlifeExtJs = id
    script.dataset.version = version
    script.addEventListener(
      'load',
      () => {
        const comp = extractComponent(window.__OPENLIFE_EXT_MODULES__?.[id])
        if (!comp) {
          reject(new Error(`扩展「${ext.title || id}」未导出默认 React 组件`))
          return
        }
        loadedVersions.set(id, version)
        resolve(comp)
      },
      { once: true },
    )
    script.addEventListener(
      'error',
      () => {
        reject(new Error(`加载扩展脚本失败：/ext/${id}/page.js`))
      },
      { once: true },
    )
    document.head.appendChild(script)
  }).finally(() => {
    inflight.delete(key)
  })

  inflight.set(key, promise)
  return promise
}
