/* Accessible, theme-aware custom dropdown replacing native OS <select> menus. */
'use strict';

(() => {
  const instances = new WeakMap();
  let openInst = null;
  let seq = 0;

  function makeChevron() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'cselect-chevron');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M4 6l4 4 4-4');
    svg.append(path);
    return svg;
  }

  function makeCheck() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'cselect-check');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M3.5 8.5l3 3 6-7');
    svg.append(path);
    return svg;
  }

  function readGroups(sel) {
    const groups = [];
    let ungrouped = null;
    for (const child of sel.children) {
      if (child.tagName === 'OPTGROUP') {
        const opts = [...child.children]
          .filter(o => o.tagName === 'OPTION')
          .map(o => ({ value: o.value, label: o.textContent.trim(), group: child.label || '', disabled: o.disabled }));
        if (opts.length) groups.push({ label: child.label || '', options: opts });
      } else if (child.tagName === 'OPTION') {
        if (!ungrouped) { ungrouped = { label: '', options: [] }; groups.push(ungrouped); }
        ungrouped.options.push({ value: child.value, label: child.textContent.trim(), group: '', disabled: child.disabled });
      }
    }
    return groups;
  }

  function closeOpen(restoreFocus = false) {
    if (!openInst) return;
    const inst = openInst;
    openInst = null;
    inst.menu.hidden = true;
    inst.trigger.classList.remove('is-open');
    inst.trigger.setAttribute('aria-expanded', 'false');
    inst.trigger.removeAttribute('aria-activedescendant');
    if (inst.search) inst.search.value = '';
    if (restoreFocus && !inst.trigger.disabled) inst.trigger.focus();
  }

  function createInstance(sel, opts = {}) {
    if (instances.has(sel)) return instances.get(sel);
    const idBase = `cselect-${++seq}`;
    const searchable = Boolean(opts.searchable);
    const compact = Boolean(opts.compact);
    const preferredPlacement = opts.placement || 'auto';
    const minMenuWidth = opts.minMenuWidth || 0;
    const placeholder = opts.placeholder || 'Select…';
    const searchPlaceholder = opts.searchPlaceholder || 'Search…';

    const wrap = document.createElement('div');
    wrap.className = `cselect${compact ? ' cselect-compact' : ''}${opts.className ? ` ${opts.className}` : ''}`;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'cselect-trigger';
    trigger.id = `${idBase}-trigger`;
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', `${idBase}-list`);

    const labelSpan = document.createElement('span');
    labelSpan.className = 'cselect-value';
    trigger.append(labelSpan, makeChevron());

    sel.parentNode.insertBefore(wrap, sel);
    wrap.append(sel, trigger);
    sel.classList.add('cselect-native');
    sel.tabIndex = -1;
    sel.setAttribute('aria-hidden', 'true');

    // Sync accessible label from existing <label for="sel.id"> or aria-label.
    const syncAriaLabel = () => {
      const explicit = sel.getAttribute('aria-label');
      if (explicit) { trigger.setAttribute('aria-label', explicit); return; }
      const linked = sel.id ? document.querySelector(`label[for="${CSS.escape(sel.id)}"]`) : null;
      if (linked) {
        if (!linked.id) linked.id = `${idBase}-label`;
        trigger.setAttribute('aria-labelledby', linked.id);
        linked.addEventListener('click', e => { e.preventDefault(); if (!trigger.disabled) trigger.focus(); }, { once: false });
      }
    };
    syncAriaLabel();

    const menu = document.createElement('div');
    menu.className = `cselect-menu${compact ? ' cselect-menu-compact' : ''}`;
    menu.hidden = true;
    menu.dataset.forSelect = sel.id || idBase;

    let search = null;
    if (searchable) {
      const searchWrap = document.createElement('div');
      searchWrap.className = 'cselect-search-wrap';
      search = document.createElement('input');
      search.type = 'search';
      search.className = 'cselect-search';
      search.placeholder = searchPlaceholder;
      search.setAttribute('aria-label', searchPlaceholder);
      search.setAttribute('autocomplete', 'off');
      search.spellcheck = false;
      searchWrap.append(search);
      menu.append(searchWrap);
    }

    const list = document.createElement('div');
    list.className = 'cselect-list';
    list.id = `${idBase}-list`;
    list.setAttribute('role', 'listbox');
    menu.append(list);
    document.body.append(menu);

    const inst = { sel, wrap, trigger, labelSpan, menu, list, search, activeIdx: -1, visibleNodes: [] };

    const syncTrigger = () => {
      const selectedOpt = sel.selectedOptions?.[0] || [...sel.options].find(o => o.value === sel.value);
      const text = selectedOpt ? selectedOpt.textContent.trim() : placeholder;
      labelSpan.textContent = text;
      labelSpan.classList.toggle('is-placeholder', !selectedOpt || selectedOpt.value === '');
      trigger.disabled = sel.disabled;
      if (sel.getAttribute('aria-label')) trigger.setAttribute('aria-label', sel.getAttribute('aria-label'));
      if (openInst === inst && sel.disabled) closeOpen(false);
    };

    const setActive = (idx, scroll = true) => {
      if (!inst.visibleNodes.length) {
        inst.activeIdx = -1;
        trigger.removeAttribute('aria-activedescendant');
        return;
      }
      const clamped = Math.max(0, Math.min(inst.visibleNodes.length - 1, idx));
      inst.visibleNodes.forEach((n, i) => n.classList.toggle('is-active', i === clamped));
      inst.activeIdx = clamped;
      const node = inst.visibleNodes[clamped];
      if (node.id) {
        if (search) search.setAttribute('aria-activedescendant', node.id);
        else trigger.setAttribute('aria-activedescendant', node.id);
      }
      if (scroll) node.scrollIntoView({ block: 'nearest' });
    };

    const choose = value => {
      const changed = sel.value !== value;
      sel.value = value;
      syncTrigger();
      closeOpen(true);
      if (changed) sel.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const renderOptions = (filterText = '') => {
      const q = filterText.trim().toLowerCase();
      const groups = readGroups(sel);
      const frag = document.createDocumentFragment();
      inst.visibleNodes = [];
      let optIdx = 0;

      for (const grp of groups) {
        const matched = q
          ? grp.options.filter(o => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q) || o.group.toLowerCase().includes(q))
          : grp.options;
        if (!matched.length) continue;
        if (grp.label) {
          const head = document.createElement('div');
          head.className = 'cselect-group';
          head.textContent = grp.label;
          frag.append(head);
        }
        for (const o of matched) {
          const item = document.createElement('div');
          item.className = 'cselect-option';
          item.id = `${idBase}-opt-${optIdx++}`;
          item.setAttribute('role', 'option');
          const selected = o.value === sel.value;
          item.setAttribute('aria-selected', String(selected));
          if (selected) item.classList.add('is-selected');
          if (o.disabled) item.setAttribute('aria-disabled', 'true');
          const txt = document.createElement('span');
          txt.className = 'cselect-option-label';
          txt.textContent = o.label;
          item.append(txt);
          if (selected) item.append(makeCheck());
          if (!o.disabled) {
            item.addEventListener('pointerenter', () => {
              const i = inst.visibleNodes.indexOf(item);
              if (i !== -1) setActive(i, false);
            });
            item.addEventListener('mousedown', e => { e.preventDefault(); });
            item.addEventListener('click', () => choose(o.value));
            inst.visibleNodes.push(item);
          }
          frag.append(item);
        }
      }

      if (!inst.visibleNodes.length) {
        const empty = document.createElement('div');
        empty.className = 'cselect-empty';
        empty.textContent = q ? 'No matches' : 'No options';
        frag.append(empty);
      }
      list.replaceChildren(frag);

      const selIdx = inst.visibleNodes.findIndex(n => n.classList.contains('is-selected'));
      setActive(q ? 0 : (selIdx !== -1 ? selIdx : 0), !q);
    };

    const position = () => {
      const r = trigger.getBoundingClientRect();
      const width = Math.min(window.innerWidth - 24, Math.max(r.width, minMenuWidth));
      menu.style.width = `${width}px`;
      const maxListH = compact ? 220 : 280;
      list.style.maxHeight = `${maxListH}px`;
      const estH = menu.offsetHeight || (maxListH + (search ? 44 : 8));
      const spaceBelow = window.innerHeight - r.bottom - 12;
      const spaceAbove = r.top - 12;
      const openUp = preferredPlacement === 'top' || (preferredPlacement !== 'bottom' && spaceBelow < Math.min(estH, 220) && spaceAbove > spaceBelow);

      let left = r.left;
      if (opts.align === 'right') left = r.right - width;
      left = Math.max(12, Math.min(window.innerWidth - width - 12, left));
      menu.style.left = `${left}px`;

      if (openUp) {
        const fitH = Math.max(120, Math.min(maxListH, spaceAbove - (search ? 52 : 16)));
        list.style.maxHeight = `${fitH}px`;
        const h = menu.offsetHeight;
        menu.style.top = `${Math.max(12, r.top - h - 6)}px`;
        menu.classList.add('is-top');
      } else {
        const fitH = Math.max(120, Math.min(maxListH, spaceBelow - (search ? 52 : 16)));
        list.style.maxHeight = `${fitH}px`;
        menu.style.top = `${Math.min(window.innerHeight - 60, r.bottom + 6)}px`;
        menu.classList.remove('is-top');
      }
    };

    const open = () => {
      if (trigger.disabled) return;
      if (openInst === inst) { closeOpen(true); return; }
      closeOpen(false);
      document.dispatchEvent(new CustomEvent('sigoo-select-open', { detail: { id: sel.id } }));
      openInst = inst;
      renderOptions('');
      menu.hidden = false;
      position();
      trigger.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
      if (search) {
        search.focus({ preventScroll: true });
      }
    };

    const onMenuKey = e => {
      if (openInst !== inst) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeOpen(true);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive(inst.activeIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive(inst.activeIdx - 1);
      } else if (e.key === 'Home' && (!search || search.selectionStart === 0)) {
        e.preventDefault();
        setActive(0);
      } else if (e.key === 'End' && (!search || search.selectionEnd === search.value.length)) {
        e.preventDefault();
        setActive(inst.visibleNodes.length - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const node = inst.visibleNodes[inst.activeIdx];
        if (node) node.click();
      } else if (e.key === 'Tab') {
        closeOpen(false);
      }
    };

    trigger.addEventListener('click', e => { e.stopPropagation(); open(); });
    trigger.addEventListener('keydown', e => {
      if (openInst === inst) { onMenuKey(e); return; }
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        open();
      }
    });
    if (search) {
      search.addEventListener('input', () => renderOptions(search.value));
      search.addEventListener('keydown', onMenuKey);
    }

    const obs = new MutationObserver(() => {
      syncTrigger();
      if (openInst === inst) renderOptions(search ? search.value : '');
    });
    obs.observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-label'] });

    inst.sync = () => {
      syncTrigger();
      if (openInst === inst) renderOptions(search ? search.value : '');
    };
    instances.set(sel, inst);
    syncTrigger();
    return inst;
  }

  document.addEventListener('pointerdown', e => {
    if (!openInst) return;
    if (openInst.menu.contains(e.target) || openInst.trigger.contains(e.target)) return;
    closeOpen(false);
  });
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && openInst) {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeOpen(true);
    }
  }, true);
  window.addEventListener('resize', () => closeOpen(false));
  window.addEventListener('scroll', e => {
    if (!openInst) return;
    if (openInst.menu.contains(e.target)) return;
    closeOpen(false);
  }, true);

  window.SigooSelect = {
    enhance: createInstance,
    sync: sel => { if (sel && instances.has(sel)) instances.get(sel).sync(); },
    closeAll: () => closeOpen(false),
    isOpen: () => Boolean(openInst),
  };
})();
