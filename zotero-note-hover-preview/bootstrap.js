/* global Services, Zotero, ZoteroNoteHoverPreview */

var _znpRootURI = null;

function _loadSubScript(url, target) {
	if (typeof Services !== "undefined" && Services.scriptloader) {
		if (typeof Services.scriptloader.loadSubScriptWithOptions === "function") {
			Services.scriptloader.loadSubScriptWithOptions(url, {
				target,
				allowUnsafeURL: true,
			});
			return;
		}
		Services.scriptloader.loadSubScript(url, target);
	}
}

function install() {}

function uninstall() {}

async function startup({ id, version, rootURI }) {
	_znpRootURI = rootURI;
	_loadSubScript(rootURI + "content/note-preview.js", this);
	if (typeof ZoteroNoteHoverPreview !== "undefined") {
		ZoteroNoteHoverPreview.init({ id, version, rootURI });
		ZoteroNoteHoverPreview.attachExistingWindows();
	}
}

function onMainWindowLoad({ window }) {
	if (typeof ZoteroNoteHoverPreview !== "undefined") {
		ZoteroNoteHoverPreview.onMainWindowLoad(window);
	}
}

function onMainWindowUnload({ window }) {
	if (typeof ZoteroNoteHoverPreview !== "undefined") {
		ZoteroNoteHoverPreview.onMainWindowUnload(window);
	}
}

function onLibraryViewLoad({ window, libraryView }) {
	if (typeof ZoteroNoteHoverPreview !== "undefined") {
		ZoteroNoteHoverPreview.onLibraryViewLoad(window, libraryView);
	}
}

function onLibraryViewUnload({ window, libraryView }) {
	if (typeof ZoteroNoteHoverPreview !== "undefined") {
		ZoteroNoteHoverPreview.onLibraryViewUnload(window, libraryView);
	}
}

function shutdown() {
	if (typeof ZoteroNoteHoverPreview !== "undefined") {
		ZoteroNoteHoverPreview.shutdown();
	}
	_znpRootURI = null;
}
