/* global Zotero */

var ZoteroNoteHoverPreview = (function () {
	const XHTML_NS = "http://www.w3.org/1999/xhtml";
	const STYLE_ID = "znp-note-hover-preview-style";
	const POPUP_ID = "znp-note-hover-preview-popup";

	const SHOW_DELAY_MS = 280;
	const HIDE_DELAY_MS = 240;

	const ALLOWED_TAGS = new Set([
		"div", "p", "br", "span", "strong", "b", "em", "i", "u", "s", "del", "ins",
		"mark", "sub", "sup", "h1", "h2", "h3", "h4", "h5", "h6",
		"ul", "ol", "li", "blockquote", "pre", "code", "hr",
		"table", "thead", "tbody", "tfoot", "tr", "th", "td",
		"a", "img", "dl", "dt", "dd"
	]);

	const ALLOWED_STYLE_PROPS = new Set([
		"color", "background-color", "font-weight", "font-style",
		"text-decoration", "text-align"
	]);

	let _rootURI = null;
	let _initialized = false;

	// Window -> { popupEl, styleEl, showTimer, hideTimer, activeItemId, activeView, isPointerInPopup, escListener, blurListener, docClickListener }
	const _windowStates = new Map();
	// LibraryView (or itemsTree element fallback) -> { win, libraryView, itemsView, treeEl, listeners, origRenderItem }
	const _attachedViews = new Map();

	function log(msg) {
		try {
			if (typeof Zotero !== "undefined" && Zotero.debug) {
				Zotero.debug("[NoteHoverPreview] " + msg);
			}
		} catch (_) {
			// ignore
		}
	}

	function createHtmlEl(doc, tag, className) {
		const el = doc.createElementNS(XHTML_NS, tag);
		if (className) {
			el.className = className;
		}
		return el;
	}

	function sanitizeStyle(styleText) {
		if (!styleText || typeof styleText !== "string") return "";
		const parts = styleText.split(";");
		const safe = [];
		for (const part of parts) {
			const idx = part.indexOf(":");
			if (idx === -1) continue;
			const prop = part.slice(0, idx).trim().toLowerCase();
			const val = part.slice(idx + 1).trim();
			if (!ALLOWED_STYLE_PROPS.has(prop)) continue;
			if (!val || /expression|url\s*\(|javascript:|behavior/i.test(val)) continue;
			safe.push(`${prop}: ${val}`);
		}
		return safe.join("; ");
	}

	function sanitizeUrl(url, allowDataImage) {
		if (!url || typeof url !== "string") return null;
		const trimmed = url.trim();
		if (/^(https?:|zotero:|mailto:)/i.test(trimmed)) {
			return trimmed;
		}
		if (allowDataImage && /^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,/i.test(trimmed)) {
			return trimmed;
		}
		return null;
	}

	function cloneSanitizedNode(srcNode, targetDoc) {
		if (!srcNode) return null;
		if (srcNode.nodeType === 3) {
			// Text node
			return targetDoc.createTextNode(srcNode.nodeValue || "");
		}
		if (srcNode.nodeType !== 1) {
			return null;
		}

		const tag = srcNode.tagName.toLowerCase();
		if (tag === "script" || tag === "style" || tag === "iframe" || tag === "object" || tag === "embed") {
			return null;
		}

		if (!ALLOWED_TAGS.has(tag)) {
			// Unwrap unknown elements but keep safe children
			const frag = targetDoc.createDocumentFragment();
			for (const child of srcNode.childNodes) {
				const cleanChild = cloneSanitizedNode(child, targetDoc);
				if (cleanChild) frag.appendChild(cleanChild);
			}
			return frag;
		}

		const el = targetDoc.createElementNS(XHTML_NS, tag);

		if (tag === "a") {
			const href = sanitizeUrl(srcNode.getAttribute("href"), false);
			if (href) {
				el.setAttribute("href", href);
				el.setAttribute("data-znp-href", href);
			}
		} else if (tag === "img") {
			const src = sanitizeUrl(srcNode.getAttribute("src"), true);
			if (src) {
				el.setAttribute("src", src);
			}
			const alt = srcNode.getAttribute("alt");
			if (alt) el.setAttribute("alt", alt);
		} else if (tag === "td" || tag === "th") {
			const colspan = srcNode.getAttribute("colspan");
			const rowspan = srcNode.getAttribute("rowspan");
			if (colspan && /^\d+$/.test(colspan)) el.setAttribute("colspan", colspan);
			if (rowspan && /^\d+$/.test(rowspan)) el.setAttribute("rowspan", rowspan);
		}

		const styleAttr = srcNode.getAttribute("style");
		if (styleAttr) {
			const safeStyle = sanitizeStyle(styleAttr);
			if (safeStyle) el.setAttribute("style", safeStyle);
		}

		for (const child of srcNode.childNodes) {
			const cleanChild = cloneSanitizedNode(child, targetDoc);
			if (cleanChild) el.appendChild(cleanChild);
		}

		return el;
	}

	function renderNoteHtmlInto(win, container, rawHtml) {
		const doc = win.document;
		container.textContent = "";

		if (!rawHtml || !rawHtml.trim()) {
			const empty = createHtmlEl(doc, "div", "znp-empty-note");
			empty.textContent = "（此笔记暂无内容）";
			container.appendChild(empty);
			return;
		}

		try {
			const parser = new win.DOMParser();
			const parsed = parser.parseFromString(rawHtml, "text/html");
			const body = parsed && parsed.body;
			if (body) {
				let hasContent = false;
				for (const child of body.childNodes) {
					const clean = cloneSanitizedNode(child, doc);
					if (clean) {
						container.appendChild(clean);
						hasContent = true;
					}
				}
				if (hasContent && container.textContent.trim().length === 0 && !container.querySelector("img")) {
					container.textContent = "";
					const empty = createHtmlEl(doc, "div", "znp-empty-note");
					empty.textContent = "（此笔记暂无内容）";
					container.appendChild(empty);
				}
				return;
			}
		} catch (e) {
			log("DOMParser fallback: " + e);
		}

		const fallback = createHtmlEl(doc, "div");
		fallback.textContent = rawHtml.replace(/<[^>]+>/g, " ").trim();
		container.appendChild(fallback);
	}

	function formatDate(dateStr) {
		if (!dateStr) return "";
		try {
			// Zotero dates are usually "YYYY-MM-DD HH:MM:SS" in UTC
			const normalized = dateStr.includes("T") ? dateStr : dateStr.replace(" ", "T") + "Z";
			const d = new Date(normalized);
			if (isNaN(d.getTime())) return dateStr.slice(0, 16);
			const y = d.getFullYear();
			const m = String(d.getMonth() + 1).padStart(2, "0");
			const day = String(d.getDate()).padStart(2, "0");
			const hh = String(d.getHours()).padStart(2, "0");
			const mm = String(d.getMinutes()).padStart(2, "0");
			return `${y}-${m}-${day} ${hh}:${mm}`;
		} catch (_) {
			return String(dateStr).slice(0, 16);
		}
	}

	function ensureWindowState(win) {
		if (!win || !win.document) return null;
		let state = _windowStates.get(win);
		if (state) return state;

		const doc = win.document;

		// Inject stylesheet
		let styleEl = doc.getElementById(STYLE_ID);
		if (!styleEl && _rootURI) {
			styleEl = createHtmlEl(doc, "link");
			styleEl.id = STYLE_ID;
			styleEl.setAttribute("rel", "stylesheet");
			styleEl.setAttribute("type", "text/css");
			styleEl.setAttribute("href", _rootURI + "content/note-preview.css");
			(doc.head || doc.documentElement).appendChild(styleEl);
		}

		// Create popup container
		let popupEl = doc.getElementById(POPUP_ID);
		if (!popupEl) {
			popupEl = createHtmlEl(doc, "div", "znp-popup");
			popupEl.id = POPUP_ID;
			doc.documentElement.appendChild(popupEl);
		}

		state = {
			win,
			popupEl,
			styleEl,
			showTimer: null,
			hideTimer: null,
			activeItemId: null,
			activeView: null,
			isPointerInPopup: false,
			requestSeq: 0,
			listeners: [],
		};

		const addListener = (target, type, fn, opts) => {
			target.addEventListener(type, fn, opts);
			state.listeners.push({ target, type, fn, opts });
		};

		addListener(popupEl, "mouseenter", () => {
			state.isPointerInPopup = true;
			clearHideTimer(state);
		});

		addListener(popupEl, "mouseleave", () => {
			state.isPointerInPopup = false;
			scheduleHide(state, HIDE_DELAY_MS);
		});

		// Handle link clicks inside sanitized note content
		addListener(popupEl, "click", (ev) => {
			const link = ev.target && ev.target.closest ? ev.target.closest("a[data-znp-href]") : null;
			if (link) {
				ev.preventDefault();
				ev.stopPropagation();
				const href = link.getAttribute("data-znp-href");
				if (href && typeof Zotero !== "undefined" && Zotero.launchURL) {
					Zotero.launchURL(href);
				}
			}
		});

		addListener(doc, "keydown", (ev) => {
			if (ev.key === "Escape") {
				hidePopup(state);
			}
		}, true);

		addListener(win, "blur", () => {
			hidePopup(state);
		});

		addListener(doc, "mousedown", (ev) => {
			if (!popupEl.classList.contains("znp-visible")) return;
			if (ev.target && popupEl.contains(ev.target)) return;
			hidePopup(state);
		}, true);

		_windowStates.set(win, state);
		return state;
	}

	function clearShowTimer(state) {
		if (state && state.showTimer) {
			state.win.clearTimeout(state.showTimer);
			state.showTimer = null;
		}
	}

	function clearHideTimer(state) {
		if (state && state.hideTimer) {
			state.win.clearTimeout(state.hideTimer);
			state.hideTimer = null;
		}
	}

	function hidePopup(state) {
		if (!state) return;
		clearShowTimer(state);
		clearHideTimer(state);
		state.requestSeq++;
		state.activeItemId = null;
		state.activeView = null;
		state.isPointerInPopup = false;
		if (state.popupEl) {
			state.popupEl.classList.remove("znp-visible");
		}
	}

	function scheduleHide(state, delayMs) {
		if (!state) return;
		clearShowTimer(state);
		clearHideTimer(state);
		state.hideTimer = state.win.setTimeout(() => {
			state.hideTimer = null;
			if (!state.isPointerInPopup) {
				hidePopup(state);
			}
		}, delayMs);
	}

	function positionPopup(win, popupEl, anchorRect, mouseX) {
		const margin = 12;
		const gap = 8;
		const vw = win.innerWidth || 1280;
		const vh = win.innerHeight || 800;

		// Measure popup size (it is already visible with opacity 0 or flex)
		const rect = popupEl.getBoundingClientRect();
		const pw = rect.width || 500;
		const ph = rect.height || 300;

		// Horizontal: center near mouseX, clamped to viewport
		let left = Math.round((mouseX || anchorRect.left + 80) - Math.min(pw * 0.25, 160));
		if (left + pw > vw - margin) {
			left = vw - pw - margin;
		}
		if (left < margin) {
			left = margin;
		}

		// Vertical: prefer below the hovered row; if not enough room, place above
		let top = Math.round(anchorRect.bottom + gap);
		if (top + ph > vh - margin) {
			const aboveTop = Math.round(anchorRect.top - ph - gap);
			if (aboveTop >= margin) {
				top = aboveTop;
			} else {
				// Pick whichever side has more room and clamp
				const spaceBelow = vh - anchorRect.bottom - margin;
				const spaceAbove = anchorRect.top - margin;
				if (spaceAbove > spaceBelow) {
					top = margin;
				} else {
					top = Math.max(margin, vh - ph - margin);
				}
			}
		}

		popupEl.style.left = left + "px";
		popupEl.style.top = top + "px";
	}

	function openNoteInZotero(win, itemsView, noteItem) {
		try {
			if (itemsView && typeof itemsView.selectItem === "function") {
				itemsView.selectItem(noteItem.id);
				return;
			}
			const zp = win.ZoteroPane || (typeof Zotero !== "undefined" && Zotero.getActiveZoteroPane && Zotero.getActiveZoteroPane());
			if (zp && typeof zp.selectItem === "function") {
				zp.selectItem(noteItem.id);
			}
		} catch (e) {
			log("openNoteInZotero error: " + e);
		}
	}

	function renderPopup(state, parentTitle, notes, anchorRect, mouseX, itemsView) {
		const win = state.win;
		const doc = win.document;
		const popupEl = state.popupEl;

		popupEl.textContent = "";
		popupEl.classList.remove("znp-cols-1", "znp-cols-2", "znp-cols-3", "znp-cols-many");

		const count = notes.length;
		if (count === 1) {
			popupEl.classList.add("znp-cols-1");
		} else if (count === 2) {
			popupEl.classList.add("znp-cols-2");
		} else if (count === 3) {
			popupEl.classList.add("znp-cols-3");
		} else {
			popupEl.classList.add("znp-cols-many");
		}

		// Header
		const header = createHtmlEl(doc, "div", "znp-header");
		const headerLeft = createHtmlEl(doc, "div", "znp-header-left");

		const titleEl = createHtmlEl(doc, "span", "znp-item-title");
		titleEl.textContent = parentTitle || "笔记预览";
		titleEl.setAttribute("title", parentTitle || "");
		headerLeft.appendChild(titleEl);

		const badge = createHtmlEl(doc, "span", "znp-badge");
		badge.textContent = count > 1 ? `${count} 条笔记 · 分栏预览` : "1 条笔记";
		headerLeft.appendChild(badge);

		const closeBtn = createHtmlEl(doc, "button", "znp-close-btn");
		closeBtn.setAttribute("type", "button");
		closeBtn.setAttribute("title", "关闭预览 (Esc)");
		closeBtn.textContent = "×";
		closeBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			hidePopup(state);
		});

		header.appendChild(headerLeft);
		header.appendChild(closeBtn);
		popupEl.appendChild(header);

		// Columns
		const colsContainer = createHtmlEl(doc, "div", "znp-columns");
		notes.forEach((note, idx) => {
			const col = createHtmlEl(doc, "div", "znp-column");

			const colHeader = createHtmlEl(doc, "div", "znp-col-header");
			const titleWrap = createHtmlEl(doc, "div", "znp-col-title-wrap");

			let noteTitle = "";
			try {
				noteTitle = note.getNoteTitle ? note.getNoteTitle() : "";
			} catch (_) {
				noteTitle = "";
			}
			const colTitle = createHtmlEl(doc, "div", "znp-col-title");
			const displayTitle = noteTitle && noteTitle.trim() ? noteTitle.trim() : `笔记 ${idx + 1}`;
			colTitle.textContent = count > 1 ? `[${idx + 1}] ${displayTitle}` : displayTitle;
			colTitle.setAttribute("title", displayTitle);
			titleWrap.appendChild(colTitle);

			const modDate = formatDate(note.dateModified || note.dateAdded);
			if (modDate) {
				const colMeta = createHtmlEl(doc, "div", "znp-col-meta");
				colMeta.textContent = `更新于 ${modDate}`;
				titleWrap.appendChild(colMeta);
			}

			const openBtn = createHtmlEl(doc, "button", "znp-open-btn");
			openBtn.setAttribute("type", "button");
			openBtn.textContent = "定位";
			openBtn.setAttribute("title", "在条目列表中定位并打开此笔记");
			openBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				hidePopup(state);
				openNoteInZotero(win, itemsView, note);
			});

			colHeader.appendChild(titleWrap);
			colHeader.appendChild(openBtn);
			col.appendChild(colHeader);

			const colBody = createHtmlEl(doc, "div", "znp-col-body");
			let noteHtml = "";
			try {
				noteHtml = note.getNote ? note.getNote() : "";
			} catch (_) {
				noteHtml = "";
			}
			renderNoteHtmlInto(win, colBody, noteHtml);
			col.appendChild(colBody);

			colsContainer.appendChild(col);
		});

		popupEl.appendChild(colsContainer);

		// Make visible offscreen briefly to measure accurately, then place
		popupEl.style.visibility = "hidden";
		popupEl.classList.add("znp-visible");
		positionPopup(win, popupEl, anchorRect, mouseX);
		popupEl.style.visibility = "visible";
	}

	function resolveItemFromRow(itemsView, rowEl, event) {
		if (!itemsView || !rowEl) return null;

		// Method 1: Stamped item ID from _renderItem hook
		const stampedId = rowEl.dataset && rowEl.dataset.znpItemId;
		if (stampedId) {
			const item = Zotero.Items.get(Number(stampedId));
			if (item) return item;
		}

		// Method 2: Stamped row index
		const stampedIdx = rowEl.dataset && rowEl.dataset.znpRowIndex;
		if (stampedIdx !== undefined && stampedIdx !== "") {
			const idx = Number(stampedIdx);
			if (!isNaN(idx) && typeof itemsView.getRow === "function") {
				const row = itemsView.getRow(idx);
				if (row && row.ref) return row.ref;
			}
		}

		// Method 3: Native data-index attribute if present
		const dataIdx = rowEl.getAttribute("data-index");
		if (dataIdx !== null && dataIdx !== "") {
			const idx = Number(dataIdx);
			if (!isNaN(idx) && typeof itemsView.getRow === "function") {
				const row = itemsView.getRow(idx);
				if (row && row.ref) return row.ref;
			}
		}

		// Method 4: VirtualizedTable helper methods
		try {
			const tree = itemsView.tree;
			if (tree) {
				let idx = -1;
				if (typeof tree.getRowIndex === "function") {
					idx = tree.getRowIndex(rowEl);
				} else if (typeof tree._getRowIndex === "function") {
					idx = tree._getRowIndex(rowEl);
				}
				if (typeof idx === "number" && idx >= 0 && typeof itemsView.getRow === "function") {
					const row = itemsView.getRow(idx);
					if (row && row.ref) return row.ref;
				}

				// Method 5: Compute index from virtualized row offset / transform
				const rowHeight = tree._rowHeight || tree.rowHeight || rowEl.getBoundingClientRect().height;
				if (rowHeight > 0) {
					let yOffset = null;
					if (rowEl.style && rowEl.style.top) {
						const parsedTop = parseFloat(rowEl.style.top);
						if (!isNaN(parsedTop)) yOffset = parsedTop;
					}
					if (yOffset === null && rowEl.style && rowEl.style.transform) {
						const m = rowEl.style.transform.match(/translateY\(\s*([\d.]+)px\s*\)/i);
						if (m) yOffset = parseFloat(m[1]);
					}
					if (yOffset !== null) {
						const computedIdx = Math.round(yOffset / rowHeight);
						if (computedIdx >= 0 && computedIdx < itemsView.rowCount) {
							const row = itemsView.getRow(computedIdx);
							if (row && row.ref) return row.ref;
						}
					}
				}
			}
		} catch (_) {
			// ignore fallback errors
		}

		// Method 6: aria-rowindex (usually 1-based, sometimes +1 for header)
		const ariaRow = rowEl.getAttribute("aria-rowindex");
		if (ariaRow !== null && ariaRow !== "") {
			const raw = Number(ariaRow);
			if (!isNaN(raw) && raw >= 1 && typeof itemsView.getRow === "function") {
				const row = itemsView.getRow(raw - 1);
				if (row && row.ref) return row.ref;
			}
		}

		return null;
	}

	async function loadNotesForItem(item) {
		if (!item) return null;

		// Case A: Hovered directly on a note item
		if (typeof item.isNote === "function" && item.isNote()) {
			if (item.deleted) return null;
			let parentTitle = "";
			if (item.parentItemID) {
				try {
					const parent = await Zotero.Items.getAsync(item.parentItemID);
					if (parent) parentTitle = parent.getField("title") || "";
				} catch (_) {
					// ignore
				}
			}
			return {
				title: parentTitle || (item.getNoteTitle ? item.getNoteTitle() : "独立笔记"),
				notes: [item],
			};
		}

		// Case B: Hovered on a regular literature item -> gather all child notes
		if (typeof item.isRegularItem === "function" && item.isRegularItem()) {
			const noteIDs = typeof item.getNotes === "function" ? item.getNotes(false) : [];
			if (!noteIDs || noteIDs.length === 0) return null;

			let notes = [];
			if (typeof Zotero.Items.getAsync === "function") {
				notes = await Zotero.Items.getAsync(noteIDs);
			} else {
				notes = Zotero.Items.get(noteIDs);
			}

			if (!Array.isArray(notes)) {
				notes = notes ? [notes] : [];
			}

			notes = notes.filter((n) => n && !n.deleted && typeof n.isNote === "function" && n.isNote());
			if (notes.length === 0) return null;

			// Keep consistent order (creation order)
			notes.sort((a, b) => {
				const da = a.dateAdded || "";
				const db = b.dateAdded || "";
				return da.localeCompare(db);
			});

			let title = "";
			try {
				title = item.getField("title") || "";
			} catch (_) {
				title = "";
			}

			return {
				title: title || "文献笔记预览",
				notes,
			};
		}

		return null;
	}

	function attachLibraryView(win, libraryView) {
		if (!win || !libraryView) return;
		if (_attachedViews.has(libraryView)) return;

		const itemsView = libraryView.itemsView;
		const treeEl =
			(typeof libraryView.getElement === "function" && libraryView.getElement("zotero-items-tree")) ||
			win.document.getElementById("zotero-items-tree");

		if (!itemsView || !treeEl) {
			log("Skipping libraryView: missing itemsView or treeEl");
			return;
		}

		const state = ensureWindowState(win);
		if (!state) return;

		// Wrap itemsView._renderItem to stamp item ID & row index on each row DOM element
		let origRenderItem = null;
		if (typeof itemsView._renderItem === "function") {
			origRenderItem = itemsView._renderItem;
			itemsView._renderItem = function (index, selection, oldDiv, columns) {
				const div = origRenderItem.apply(this, arguments);
				try {
					if (div && div.dataset) {
						div.dataset.znpRowIndex = String(index);
						const row = typeof this.getRow === "function" ? this.getRow(index) : null;
						if (row && row.id) {
							div.dataset.znpItemId = String(row.id);
						} else {
							delete div.dataset.znpItemId;
						}
					}
				} catch (_) {
					// Never interfere with Zotero item tree rendering
				}
				return div;
			};
		}

		const viewRecord = {
			win,
			libraryView,
			itemsView,
			treeEl,
			origRenderItem,
			listeners: [],
			lastHoverItemId: null,
		};

		const addListener = (target, type, fn, opts) => {
			target.addEventListener(type, fn, opts);
			viewRecord.listeners.push({ target, type, fn, opts });
		};

		addListener(treeEl, "mousemove", (ev) => {
			const rowEl = ev.target && ev.target.closest ? ev.target.closest(".row") : null;
			if (!rowEl || !treeEl.contains(rowEl)) {
				if (viewRecord.lastHoverItemId !== null) {
					viewRecord.lastHoverItemId = null;
					scheduleHide(state, HIDE_DELAY_MS);
				}
				return;
			}

			const item = resolveItemFromRow(itemsView, rowEl, ev);
			if (!item) {
				viewRecord.lastHoverItemId = null;
				scheduleHide(state, HIDE_DELAY_MS);
				return;
			}

			// Ignore attachment/annotation rows that have no notes
			const canHaveNotes =
				(typeof item.isRegularItem === "function" && item.isRegularItem()) ||
				(typeof item.isNote === "function" && item.isNote());
			if (!canHaveNotes) {
				if (viewRecord.lastHoverItemId !== item.id) {
					viewRecord.lastHoverItemId = item.id;
					scheduleHide(state, HIDE_DELAY_MS);
				}
				return;
			}

			// If already showing for this exact item, just cancel any pending hide
			if (state.activeItemId === item.id && state.popupEl.classList.contains("znp-visible")) {
				clearHideTimer(state);
				viewRecord.lastHoverItemId = item.id;
				return;
			}

			// If already scheduled for this exact item, do nothing
			if (viewRecord.lastHoverItemId === item.id && state.showTimer) {
				clearHideTimer(state);
				return;
			}

			viewRecord.lastHoverItemId = item.id;
			clearHideTimer(state);
			clearShowTimer(state);

			const anchorRect = rowEl.getBoundingClientRect();
			const mouseX = ev.clientX;
			const seq = ++state.requestSeq;

			state.showTimer = win.setTimeout(async () => {
				state.showTimer = null;
				if (seq !== state.requestSeq) return;
				try {
					const data = await loadNotesForItem(item);
					if (seq !== state.requestSeq) return;
					if (!data || !data.notes || data.notes.length === 0) {
						if (!state.isPointerInPopup) {
							hidePopup(state);
						}
						return;
					}
					state.activeItemId = item.id;
					state.activeView = libraryView;
					renderPopup(state, data.title, data.notes, anchorRect, mouseX, itemsView);
				} catch (e) {
					log("Error showing note preview: " + e);
				}
			}, SHOW_DELAY_MS);
		});

		addListener(treeEl, "mouseleave", () => {
			viewRecord.lastHoverItemId = null;
			scheduleHide(state, HIDE_DELAY_MS);
		});

		// Hide popup immediately when scrolling the items list
		addListener(treeEl, "wheel", () => {
			if (!state.isPointerInPopup) {
				hidePopup(state);
			}
		}, { passive: true });

		_attachedViews.set(libraryView, viewRecord);

		// Force re-render so visible rows get data-znp-item-id immediately
		try {
			if (itemsView.tree && typeof itemsView.tree.invalidate === "function") {
				itemsView.tree.invalidate();
			}
		} catch (_) {
			// ignore
		}

		log("Attached to library view");
	}

	function detachLibraryView(libraryView) {
		const record = _attachedViews.get(libraryView);
		if (!record) return;

		for (const { target, type, fn, opts } of record.listeners) {
			try {
				target.removeEventListener(type, fn, opts);
			} catch (_) {
				// ignore
			}
		}

		if (record.origRenderItem && record.itemsView) {
			try {
				record.itemsView._renderItem = record.origRenderItem;
			} catch (_) {
				// ignore
			}
		}

		const state = _windowStates.get(record.win);
		if (state && state.activeView === libraryView) {
			hidePopup(state);
		}

		_attachedViews.delete(libraryView);
		log("Detached from library view");
	}

	function cleanupWindow(win) {
		const state = _windowStates.get(win);
		if (!state) return;

		hidePopup(state);

		for (const { target, type, fn, opts } of state.listeners) {
			try {
				target.removeEventListener(type, fn, opts);
			} catch (_) {
				// ignore
			}
		}

		try {
			if (state.popupEl && state.popupEl.parentNode) {
				state.popupEl.parentNode.removeChild(state.popupEl);
			}
		} catch (_) {
			// ignore
		}

		try {
			if (state.styleEl && state.styleEl.parentNode) {
				state.styleEl.parentNode.removeChild(state.styleEl);
			}
		} catch (_) {
			// ignore
		}

		_windowStates.delete(win);
	}

	return {
		init({ rootURI }) {
			_rootURI = rootURI;
			_initialized = true;
			log("Initialized with rootURI: " + rootURI);
		},

		attachExistingWindows() {
			if (!_initialized) return;
			try {
				const wins = Zotero.getMainWindows ? Zotero.getMainWindows() : [];
				for (const win of wins) {
					ensureWindowState(win);
					const zp = win.ZoteroPane;
					if (!zp) continue;

					// Zotero 11: multiple library views per window
					if (Array.isArray(zp.libraryViews) && zp.libraryViews.length > 0) {
						for (const lv of zp.libraryViews) {
							if (lv && lv.itemsView) {
								attachLibraryView(win, lv);
							}
						}
					} else if (zp.libraryView && zp.libraryView.itemsView) {
						attachLibraryView(win, zp.libraryView);
					} else if (zp.itemsView) {
						// Zotero 7-10 fallback
						attachLibraryView(win, zp);
					}
				}
			} catch (e) {
				log("attachExistingWindows error: " + e);
			}
		},

		onMainWindowLoad(win) {
			if (!_initialized) return;
			ensureWindowState(win);

			// In Zotero 11, onLibraryViewLoad handles each library tab.
			// For Zotero 7-10 (where onLibraryViewLoad does not exist), attach here if itemsView is ready.
			try {
				const zp = win.ZoteroPane;
				if (zp && !("libraryViews" in zp) && zp.itemsView) {
					attachLibraryView(win, zp);
				}
			} catch (e) {
				log("onMainWindowLoad error: " + e);
			}
		},

		onMainWindowUnload(win) {
			// Detach any views belonging to this window
			for (const [lv, record] of Array.from(_attachedViews.entries())) {
				if (record.win === win) {
					detachLibraryView(lv);
				}
			}
			cleanupWindow(win);
		},

		onLibraryViewLoad(win, libraryView) {
			if (!_initialized) return;
			ensureWindowState(win);
			attachLibraryView(win, libraryView);
		},

		onLibraryViewUnload(win, libraryView) {
			detachLibraryView(libraryView);
		},

		shutdown() {
			for (const lv of Array.from(_attachedViews.keys())) {
				detachLibraryView(lv);
			}
			for (const win of Array.from(_windowStates.keys())) {
				cleanupWindow(win);
			}
			_initialized = false;
			_rootURI = null;
			log("Shutdown complete");
		},
	};
})();
