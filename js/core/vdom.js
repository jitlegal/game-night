/**
 * A deliberately tiny virtual DOM.
 *  - h('div.card.big', {onclick, key, hook, style}, ...children)
 *  - render(container, vnode) patches the container in place.
 * All strings become text nodes, so player-supplied text can never inject HTML.
 * hook: { mount(el, vnode), update(el, vnode, oldVnode), unmount(el) } for canvases and widgets.
 */
const SVG_NS = 'http://www.w3.org/2000/svg';

export function h(sel, props, ...children) {
  if (props == null || typeof props !== 'object' || Array.isArray(props) || props.__v) {
    if (props != null) children.unshift(props);
    props = {};
  }
  const parts = sel.split('.');
  let tag = parts[0] || 'div';
  let id;
  if (tag.includes('#')) [tag, id] = tag.split('#');
  const p = { ...props };
  const cls = parts.slice(1).join(' ');
  if (cls) p.class = p.class ? `${cls} ${p.class}` : cls;
  if (id) p.id = id;
  return { __v: 1, tag, props: p, key: p.key, children: flatten(children, []) };
}

function flatten(list, out) {
  for (const c of list) {
    if (c == null || c === false || c === true) continue;
    if (Array.isArray(c)) flatten(c, out);
    else if (typeof c === 'object' && c.__v) out.push(c);
    else out.push({ __v: 1, text: String(c) });
  }
  return out;
}

function dispatch(e) {
  const fn = this.__h && this.__h[e.type];
  if (fn) fn(e);
}

function setProps(el, oldP, newP, isSvg) {
  for (const k in oldP) if (!(k in newP)) removeProp(el, k, isSvg);
  for (const k in newP) {
    if (k === 'key' || k === 'hook') continue;
    const nv = newP[k];
    if (k.startsWith('on')) {
      const ev = k.slice(2).toLowerCase();
      el.__h = el.__h || {};
      if (!el.__h[ev]) el.addEventListener(ev, dispatch, ev.startsWith('touch') || ev.startsWith('pointer') ? { passive: false } : undefined);
      el.__h[ev] = nv;
      continue;
    }
    const ov = oldP[k];
    if (nv === ov && k !== 'value' && k !== 'checked') continue;
    if (k === 'style') {
      if (typeof nv === 'string') el.style.cssText = nv;
      else {
        el.style.cssText = '';
        for (const s in nv || {}) el.style.setProperty(s, nv[s]);
      }
    } else if (k === 'class') {
      if (isSvg) el.setAttribute('class', nv); else el.className = nv || '';
    } else if (!isSvg && (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected')) {
      if (el[k] !== nv) el[k] = nv ?? (k === 'value' ? '' : false);
    } else if (nv == null || nv === false) {
      el.removeAttribute(k);
    } else {
      el.setAttribute(k, nv === true ? '' : nv);
    }
  }
}

function removeProp(el, k, isSvg) {
  if (k === 'key' || k === 'hook') return;
  if (k.startsWith('on')) { if (el.__h) el.__h[k.slice(2).toLowerCase()] = null; return; }
  if (k === 'style') el.style.cssText = '';
  else if (k === 'class') { if (isSvg) el.removeAttribute('class'); else el.className = ''; }
  else if (!isSvg && (k === 'disabled' || k === 'checked')) el[k] = false;
  else el.removeAttribute(k);
}

function create(v, isSvg) {
  if (v.text !== undefined) return (v.el = document.createTextNode(v.text));
  isSvg = isSvg || v.tag === 'svg';
  const el = (v.el = isSvg ? document.createElementNS(SVG_NS, v.tag) : document.createElement(v.tag));
  setProps(el, {}, v.props, isSvg);
  for (const c of v.children) el.appendChild(create(c, isSvg));
  if (v.props.hook && v.props.hook.mount) v.props.hook.mount(el, v);
  return el;
}

function unmount(v) {
  if (v.text !== undefined) return;
  for (const c of v.children) unmount(c);
  if (v.props.hook && v.props.hook.unmount) v.props.hook.unmount(v.el);
}

function patch(parent, ov, nv, isSvg) {
  if (ov.text !== undefined && nv.text !== undefined) {
    nv.el = ov.el;
    if (ov.text !== nv.text) ov.el.nodeValue = nv.text;
    return nv.el;
  }
  if (ov.text !== undefined || nv.text !== undefined || ov.tag !== nv.tag || ov.key !== nv.key) {
    const el = create(nv, isSvg);
    unmount(ov);
    parent.replaceChild(el, ov.el);
    return el;
  }
  const el = (nv.el = ov.el);
  isSvg = isSvg || nv.tag === 'svg';
  setProps(el, ov.props, nv.props, isSvg);
  patchChildren(el, ov.children, nv.children, isSvg);
  if (nv.props.hook && nv.props.hook.update) nv.props.hook.update(el, nv, ov);
  return el;
}

function patchChildren(el, oldC, newC, isSvg) {
  const keyed = new Map();
  const unkeyed = [];
  for (const c of oldC) {
    if (c.key != null) keyed.set(c.key, c);
    else unkeyed.push(c);
  }
  const used = new Set();
  let ui = 0;
  for (let i = 0; i < newC.length; i++) {
    const nc = newC[i];
    const oc = nc.key != null ? keyed.get(nc.key) : unkeyed[ui++];
    let node;
    if (oc && !used.has(oc)) {
      used.add(oc);
      node = patch(el, oc, nc, isSvg);
    } else {
      node = create(nc, isSvg);
    }
    const cur = el.childNodes[i];
    if (cur !== node) el.insertBefore(node, cur || null);
  }
  for (const c of oldC) {
    if (!used.has(c)) {
      unmount(c);
      if (c.el.parentNode === el) el.removeChild(c.el);
    }
  }
}

export function render(container, vnode) {
  if (!container.__vk) container.textContent = '';
  const next = vnode ? [vnode] : [];
  patchChildren(container, container.__vk || [], next, false);
  container.__vk = next;
}
