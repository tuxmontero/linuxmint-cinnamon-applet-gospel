/*
 * Gospel of the Day — a Cinnamon applet
 *
 * Shows the daily Mass readings, Gospel and commentary from Evangelizo.org.
 * The panel icon is a Latin cross; clicking it opens a reading panel.
 *
 * Texts are fetched by scripts/evangelizo.py, which talks only to
 * feed.evangelizo.org and caches each day under ~/.cache/gospel-of-the-day.
 */

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Util = imports.misc.util;

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Pango = imports.gi.Pango;

const Mainloop = imports.mainloop;
const Gettext = imports.gettext;

const UUID = "gospel-of-the-day@jonathan";
const SOURCE_URL = "https://www.evangelizo.org";

const TABS = ["readings", "gospel", "commentary"];

/* Rites, languages, payload normalization and copy formatting live in
 * model.js so the same logic can be tested without Cinnamon. */
let Model = null;

/* The feed refuses dates more than 30 days before today and any future date. */
const DAY_RANGE = 30;

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(text) {
    let translated = Gettext.dgettext(UUID, text);
    if (translated !== text)
        return translated;
    return Gettext.gettext(text);
}

/* ------------------------------------------------------------------ *
 * Small compatibility helpers.
 *
 * Cinnamon moved from Clutter 2 to Clutter 7 in 5.4, which renamed or
 * removed several container methods. These wrappers pick whichever call
 * the running version actually provides.
 * ------------------------------------------------------------------ */

function addChild(parent, child) {
    if (typeof parent.add_child === "function")
        parent.add_child(child);
    else
        parent.add_actor(child);
}

function setScrollChild(scrollView, child) {
    if (typeof scrollView.add_actor === "function") {
        scrollView.add_actor(child);
        return;
    }
    if (typeof scrollView.set_child === "function") {
        scrollView.set_child(child);
        return;
    }
    scrollView.add_child(child);
}

function setScrollPolicy(scrollView) {
    try {
        scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        return;
    } catch (e) { /* fall through */ }
    try {
        const Gtk = imports.gi.Gtk;
        scrollView.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC);
    } catch (e) {
        global.logWarning(UUID + ": could not set scroll policy: " + e);
    }
}

function verticalAdjustment(scrollView) {
    try {
        if (typeof scrollView.get_vscroll_bar === "function")
            return scrollView.get_vscroll_bar().get_adjustment();
    } catch (e) { /* fall through */ }
    try {
        if (scrollView.vscroll)
            return scrollView.vscroll.adjustment;
    } catch (e) { /* fall through */ }
    try {
        if (typeof scrollView.get_vadjustment === "function")
            return scrollView.get_vadjustment();
    } catch (e) { /* fall through */ }
    return null;
}

function scale() {
    return global.ui_scale || 1;
}

/* ------------------------------------------------------------------ */

function MyApplet(metadata, orientation, panel_height, instance_id) {
    this._init(metadata, orientation, panel_height, instance_id);
}

MyApplet.prototype = {
    __proto__: Applet.TextIconApplet.prototype,

    _init: function (metadata, orientation, panel_height, instance_id) {
        Applet.TextIconApplet.prototype._init.call(this, orientation, panel_height, instance_id);

        this._metadata = metadata;
        this._orientation = orientation;
        this._scriptPath = GLib.build_filenamev([metadata.path, "scripts", "evangelizo.py"]);

        if (!Model) {
            imports.searchPath.unshift(metadata.path);
            Model = imports.model;
        }

        /* View state */
        this._offset = 0;              // days from today (0 = today, -30 minimum)
        this._tab = "gospel";
        this._data = null;
        this._error = null;
        this._fetching = false;
        this._pickerMode = "";
        this._pickerRite = "";
        this._midnightId = 0;

        try {
            this._loadSettings(instance_id);
            this._buildPanelButton();
            this._buildMenu();
            this._scheduleMidnightRefresh();
            this._pruneCache();

            this._tab = this.defaultTab || "gospel";
            this._pickerMode = this.language ? "" : "rite";

            this._refreshChrome();
            this._render();
        } catch (e) {
            global.logError(UUID + ": failed to start: " + e);
        }
    },

    /* -------------------------------------------------------------- *
     * Settings
     * -------------------------------------------------------------- */

    _loadSettings: function (instance_id) {
        this.settings = new Settings.AppletSettings(this, UUID, instance_id);

        const IN = Settings.BindingDirection.IN;

        /* Cinnamon calls these callbacks as plain functions, so bind them here
         * rather than passing bare method references. */
        this.settings.bindProperty(IN, "language", "language",
            () => this._onLanguageChanged(), null);
        this.settings.bindProperty(IN, "default-tab", "defaultTab", null, null);
        this.settings.bindProperty(IN, "panel-icon", "panelIcon",
            () => this._applyPanelIcon(), null);
        this.settings.bindProperty(IN, "show-panel-label", "showPanelLabel",
            () => this._refreshChrome(), null);
        this.settings.bindProperty(IN, "menu-width", "menuWidth",
            () => this._onGeometryChanged(), null);
        this.settings.bindProperty(IN, "menu-height", "menuHeight",
            () => this._onGeometryChanged(), null);
        this.settings.bindProperty(IN, "text-size", "textSize",
            () => this._onGeometryChanged(), null);
        this.settings.bindProperty(IN, "colour-theme", "colourTheme",
            () => this._applyTheme(), null);
    },

    /* Called from the "Refresh now" button in the settings window. */
    refreshFromSettings: function () {
        this._fetch(true);
    },

    _onLanguageChanged: function () {
        if (!this.menu)
            return;
        this._data = null;
        this._error = null;
        this._offset = 0;
        this._pickerMode = this.language ? "" : "rite";
        this._refreshChrome();
        this._render();
        if (this.language && this._pickerMode === "" && this.menu.isOpen)
            this._fetch(false);
    },

    _onGeometryChanged: function () {
        if (!this.menu)
            return;
        this._applyGeometry();
        this._render();
    },

    /* -------------------------------------------------------------- *
     * Panel button
     * -------------------------------------------------------------- */

    _buildPanelButton: function () {
        this._applyPanelIcon();
        this.set_applet_tooltip(_("Gospel of the Day"));

        /* Middle-click refreshes. The Applet base class only routes button 1
         * to on_applet_clicked, so listen for button 2 directly. */
        this.actor.connect("button-press-event", (actor, event) => {
            if (event.get_button() === 2) {
                this._fetch(true);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._buildContextMenu();
    },

    _iconPath: function (filename) {
        return GLib.build_filenamev([this._metadata.path, "icons", filename]);
    },

    _applyPanelIcon: function () {
        try {
            if (this.panelIcon === "badge")
                this.set_applet_icon_path(this._iconPath("gospel-cross-badge.svg"));
            else
                this.set_applet_icon_symbolic_path(this._iconPath("gospel-cross-symbolic.svg"));
        } catch (e) {
            /* Very old Cinnamon lacks the *_path variants; fall back to the
             * icon theme, which picks up the applet's icons directory. */
            this.set_applet_icon_symbolic_name("gospel-cross-symbolic");
        }
    },

    _buildContextMenu: function () {
        let refresh = new PopupMenu.PopupIconMenuItem(
            _("Refresh"), "view-refresh-symbolic", St.IconType.SYMBOLIC);
        refresh.connect("activate", () => this._fetch(true));
        this._applet_context_menu.addMenuItem(refresh);

        let copy = new PopupMenu.PopupIconMenuItem(
            _("Copy this page"), "edit-copy-symbolic", St.IconType.SYMBOLIC);
        copy.connect("activate", () => this._copyCurrentTab());
        this._applet_context_menu.addMenuItem(copy);

        this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        let site = new PopupMenu.PopupIconMenuItem(
            _("Open Evangelizo.org"), "web-browser-symbolic", St.IconType.SYMBOLIC);
        site.connect("activate", () => Util.spawnCommandLine("xdg-open " + SOURCE_URL));
        this._applet_context_menu.addMenuItem(site);
    },

    /* -------------------------------------------------------------- *
     * Menu construction
     * -------------------------------------------------------------- */

    _buildMenu: function () {
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, this._orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.actor.add_style_class_name("gospel-popup");

        let section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(section);

        this.mainBox = new St.BoxLayout({
            vertical: true,
            style_class: "gospel-menu"
        });
        addChild(section.actor, this.mainBox);

        this._buildHeader();
        this._buildDateRow();
        this._buildLanguageRow();
        this._buildTabRow();
        this._buildContentArea();
        this._buildFooter();

        this._applyGeometry();
        this._applyTheme();

        this.menu.connect("open-state-changed", (menu, open) => {
            if (open)
                this._onMenuOpened();
        });

        this.menu.actor.connect("key-press-event", (actor, event) => this._onKeyPress(actor, event));
    },

    _buildHeader: function () {
        let header = new St.BoxLayout({
            vertical: true,
            style_class: "gospel-header"
        });

        this.badge = new St.Icon({
            gicon: new Gio.FileIcon({
                file: Gio.File.new_for_path(this._iconPath("gospel-cross-badge.svg"))
            }),
            icon_size: 34,
            style_class: "gospel-badge"
        });
        this.badge.set_x_align(Clutter.ActorAlign.CENTER);
        addChild(header, this.badge);

        this.titleLabel = this._makeLabel("", "gospel-title");
        this.titleLabel.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
        addChild(header, this.titleLabel);

        this.subtitleLabel = this._makeLabel("", "gospel-subtitle");
        this.subtitleLabel.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
        addChild(header, this.subtitleLabel);

        addChild(this.mainBox, header);
    },

    _buildDateRow: function () {
        let row = new St.BoxLayout({ style_class: "gospel-daterow" });

        this.prevButton = this._makeButton("‹", "gospel-nav", () => this._stepDay(-1));
        this.prevButton.set_y_align(Clutter.ActorAlign.CENTER);
        addChild(row, this.prevButton);

        this.dateLabel = new St.Label({ text: "", style_class: "gospel-date" });
        this.dateLabel.set_x_expand(true);
        this.dateLabel.set_y_align(Clutter.ActorAlign.CENTER);
        this.dateLabel.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
        addChild(row, this.dateLabel);

        this.todayButton = this._makeButton(_("Today"), "gospel-today", () => {
            if (this._offset !== 0) {
                this._offset = 0;
                this._data = null;
                this._error = null;
                this._refreshChrome();
                this._fetch(false);
            }
        });
        this.todayButton.set_y_align(Clutter.ActorAlign.CENTER);
        addChild(row, this.todayButton);

        this.nextButton = this._makeButton("›", "gospel-nav", () => this._stepDay(1));
        this.nextButton.set_y_align(Clutter.ActorAlign.CENTER);
        addChild(row, this.nextButton);

        addChild(this.mainBox, row);
    },

    _buildLanguageRow: function () {
        let row = new St.BoxLayout({ style_class: "gospel-langrow" });

        this.riteButton = this._makeButton("", "gospel-chip", () => this._toggleRitePicker());
        this.riteButton.set_x_expand(true);
        addChild(row, this.riteButton);

        this.langButton = this._makeButton("", "gospel-chip", () => this._toggleLanguagePicker());
        this.langButton.set_x_expand(true);
        addChild(row, this.langButton);

        this.refreshButton = new St.Button({
            style_class: "gospel-refresh",
            can_focus: true,
            child: new St.Icon({
                icon_name: "view-refresh-symbolic",
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 14
            })
        });
        this.refreshButton.connect("clicked", () => this._fetch(true));
        addChild(row, this.refreshButton);

        addChild(this.mainBox, row);
    },

    _buildTabRow: function () {
        this.tabRow = new St.BoxLayout({ style_class: "gospel-tabs" });
        this.tabButtons = {};

        let labels = {
            readings: _("Readings"),
            gospel: _("Gospel"),
            commentary: _("Commentary")
        };

        TABS.forEach((name) => {
            let button = this._makeButton(labels[name], "gospel-tab", () => this._selectTab(name));
            button.set_x_expand(true);
            this.tabButtons[name] = button;
            addChild(this.tabRow, button);
        });

        addChild(this.mainBox, this.tabRow);
    },

    _buildContentArea: function () {
        this.scrollView = new St.ScrollView({ style_class: "gospel-scroll" });
        setScrollPolicy(this.scrollView);
        this.scrollView.set_x_expand(true);
        this.scrollView.set_y_expand(true);

        this.contentBox = new St.BoxLayout({
            vertical: true,
            style_class: "gospel-content"
        });
        setScrollChild(this.scrollView, this.contentBox);

        addChild(this.mainBox, this.scrollView);
    },

    _buildFooter: function () {
        let footer = new St.BoxLayout({ style_class: "gospel-footer" });

        this.sourceButton = this._makeButton("Evangelizo.org", "gospel-source", () => {
            Util.spawnCommandLine("xdg-open " + SOURCE_URL);
            this.menu.close();
        });
        this.sourceButton.set_x_expand(true);
        addChild(footer, this.sourceButton);

        addChild(this.mainBox, footer);
    },

    /* -------------------------------------------------------------- *
     * Widget helpers
     * -------------------------------------------------------------- */

    _makeLabel: function (text, styleClass) {
        let label = new St.Label({
            text: text || "",
            style_class: styleClass,
            reactive: true
        });
        let clutterText = label.clutter_text;
        clutterText.set_line_wrap(true);
        clutterText.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
        clutterText.set_ellipsize(Pango.EllipsizeMode.NONE);
        clutterText.set_selectable(true);
        clutterText.set_editable(false);
        clutterText.set_reactive(true);
        label.set_x_expand(true);

        clutterText.connect("button-press-event", () => {
            try {
                clutterText.grab_key_focus();
            } catch (e) { /* ignore */ }
            return Clutter.EVENT_PROPAGATE;
        });
        clutterText.connect("key-press-event", (actor, event) => {
            if (!this._isCopyKey(event))
                return Clutter.EVENT_PROPAGATE;
            let selection = "";
            try {
                selection = actor.get_selection();
            } catch (e) {
                selection = "";
            }
            if (selection)
                this._copyText(selection);
            return Clutter.EVENT_STOP;
        });
        label.connect("button-press-event", () => Clutter.EVENT_STOP);

        return label;
    },

    _makeButton: function (label, styleClass, onClick) {
        let button = new St.Button({
            label: label,
            style_class: styleClass,
            can_focus: true
        });
        button.connect("clicked", () => {
            onClick();
            return Clutter.EVENT_STOP;
        });
        return button;
    },

    _applyGeometry: function () {
        let width = Math.round((this.menuWidth || 460) * scale());
        let height = Math.round((this.menuHeight || 520) * scale());
        this.mainBox.set_width(width);
        this.scrollView.set_height(height);
        /* 28px of menu padding plus room for the scrollbar. Horizontal
         * scrolling is off, so an over-wide content box clips the text. */
        this.contentBox.set_width(width - Math.round(48 * scale()));
    },

    _applyTheme: function () {
        if (!this.menu || !this.mainBox)
            return;
        let plum = this.colourTheme !== "desktop";
        if (plum) {
            this.mainBox.add_style_class_name("gospel-plum");
            this.menu.actor.add_style_class_name("gospel-plum-popup");
        } else {
            this.mainBox.remove_style_class_name("gospel-plum");
            this.menu.actor.remove_style_class_name("gospel-plum-popup");
        }
    },

    /* -------------------------------------------------------------- *
     * Dates
     * -------------------------------------------------------------- */

    _dateFor: function (offset) {
        let date = new Date();
        date.setHours(12, 0, 0, 0);   // midday keeps DST changes from shifting the day
        date.setDate(date.getDate() + offset);
        return date;
    },

    _isoDate: function (offset) {
        let date = this._dateFor(offset);
        let month = ("0" + (date.getMonth() + 1)).slice(-2);
        let day = ("0" + date.getDate()).slice(-2);
        return date.getFullYear() + "-" + month + "-" + day;
    },

    _prettyDate: function (offset) {
        let date = this._dateFor(offset);
        try {
            let stamp = GLib.DateTime.new_local(
                date.getFullYear(), date.getMonth() + 1, date.getDate(), 12, 0, 0);
            /* Translators: strftime format for the date shown above the readings. */
            let text = stamp.format(_("%B %e, %Y"));
            if (text)
                return text.replace(/\s+/g, " ").trim();
        } catch (e) { /* fall through to the plain form */ }
        return this._isoDate(offset);
    },

    _stepDay: function (delta) {
        let target = this._offset + delta;
        if (target < -DAY_RANGE || target > 0)
            return;
        this._offset = target;
        this._data = null;
        this._error = null;
        this._refreshChrome();
        this._fetch(false);
    },

    /* -------------------------------------------------------------- *
     * Fetching
     * -------------------------------------------------------------- */

    _fetch: function (force) {
        if (!this.language || this._pickerMode !== "") {
            if (!this.language)
                this._pickerMode = "rite";
            this._render();
            return;
        }
        if (this._fetching)
            return;

        this._fetching = true;
        this._error = null;
        this._render();

        let command = "python3 " + GLib.shell_quote(this._scriptPath) +
            " --lang " + GLib.shell_quote(this.language) +
            " --date " + GLib.shell_quote(this._isoDate(this._offset));
        if (force)
            command += " --refresh";

        try {
            Util.spawnCommandLineAsyncIO(command, (stdout, stderr, exitCode) => {
                this._fetching = false;
                this._onFetched(stdout, stderr, exitCode);
            });
        } catch (e) {
            this._fetching = false;
            this._error = _("Could not run the reading script.");
            global.logError(UUID + ": " + e);
            this._render();
        }
    },

    _onFetched: function (stdout, stderr, exitCode) {
        let payload = Model ? Model.parsePayload(stdout) : null;

        if (exitCode !== 0 || !payload) {
            this._data = null;
            let detail = (stderr || "").trim();
            this._error = detail || _("The readings could not be read. Check your connection and try again.");
            if (detail)
                global.logWarning(UUID + ": " + detail);
        } else {
            this._data = payload;
            this._error = null;
        }

        this._refreshChrome();
        this._render();
        this._scrollToTop();
    },

    _pruneCache: function () {
        try {
            Util.spawnCommandLineAsync(
                "python3 " + GLib.shell_quote(this._scriptPath) + " --prune");
        } catch (e) { /* housekeeping only */ }
    },

    /* -------------------------------------------------------------- *
     * Chrome (header, date row, tabs, tooltip, panel label)
     * -------------------------------------------------------------- */

    _refreshChrome: function () {
        let data = this._data;

        let title = (data && data.liturgicalTitle) ? data.liturgicalTitle : _("Gospel of the Day");
        this.titleLabel.set_text(title);

        let subtitle = (data && data.saint) ? data.saint : "";
        this.subtitleLabel.set_text(subtitle);
        this.subtitleLabel.visible = subtitle.length > 0;

        this.dateLabel.set_text(this._prettyDate(this._offset));

        this.prevButton.reactive = this._offset > -DAY_RANGE;
        this.nextButton.reactive = this._offset < 0;
        this.todayButton.reactive = this._offset !== 0;
        this._setDimmed(this.prevButton, !this.prevButton.reactive);
        this._setDimmed(this.nextButton, !this.nextButton.reactive);
        this._setDimmed(this.todayButton, !this.todayButton.reactive);

        this.riteButton.set_label(this._riteShortName());
        this.langButton.set_label(this._languageName() || _("Choose a language"));

        TABS.forEach((name) => {
            let button = this.tabButtons[name];
            if (name === this._tab)
                button.add_style_class_name("gospel-tab-active");
            else
                button.remove_style_class_name("gospel-tab-active");
        });

        this._refreshPanel();
    },

    _setDimmed: function (widget, dimmed) {
        if (dimmed)
            widget.add_style_class_name("gospel-disabled");
        else
            widget.remove_style_class_name("gospel-disabled");
    },

    _refreshPanel: function () {
        let title = (this._data && this._data.liturgicalTitle) ? this._data.liturgicalTitle : "";

        if (this.showPanelLabel && title) {
            let short = title.length > 28 ? title.substring(0, 27) + "…" : title;
            this.set_applet_label(" " + short);
            this.hide_applet_label(false);
        } else {
            this.set_applet_label("");
            this.hide_applet_label(true);
        }

        let tooltip = _("Gospel of the Day");
        if (title)
            tooltip = title + "\n" + this._prettyDate(this._offset);
        if (this._data && this._data.stale)
            tooltip += "\n" + _("Showing a saved copy.");
        this.set_applet_tooltip(tooltip);
    },

    _languageName: function () {
        return Model && this.language ? Model.languageLabel(this.language) : "";
    },

    _riteShortName: function () {
        if (!Model)
            return "";
        let rite = Model.riteEntry(Model.riteForLanguage(this.language).code);
        return rite.short || rite.name || "";
    },

    /* -------------------------------------------------------------- *
     * Content rendering
     * -------------------------------------------------------------- */

    _render: function () {
        if (this.menu && this.menu.isOpen && this.menu.actor)
            this.menu.actor.grab_key_focus();
        this.contentBox.destroy_all_children();

        if (this._pickerMode !== "") {
            this._renderPicker();
            return;
        }
        if (!this.language) {
            this._pickerMode = "rite";
            this._renderPicker();
            return;
        }
        if (this._fetching && !this._data) {
            this._renderNotice(_("Loading the readings…"));
            return;
        }
        if (this._error) {
            this._renderNotice(this._error);
            return;
        }
        if (!this._data) {
            this._renderNotice(_("Open the panel to load today's readings."));
            return;
        }

        if (this._data.stale)
            this._renderNotice(_("Offline — showing a saved copy."), "gospel-notice-stale");

        if (this._tab === "readings")
            this._renderReadings();
        else if (this._tab === "gospel")
            this._renderGospel();
        else
            this._renderCommentary();
    },

    _rtl: function () {
        return !!(this._data && this.language && Model.isRtlLanguage(this.language));
    },

    _addBody: function (text) {
        let label = this._makeLabel(text, "gospel-body");
        if (this._rtl())
            label.clutter_text.set_line_alignment(Pango.Alignment.RIGHT);
        label.style = "font-size: " + (this.textSize || 11) + "pt;";
        addChild(this.contentBox, label);
    },

    _addHeading: function (text) {
        let label = this._makeLabel(text, "gospel-heading");
        if (this._rtl())
            label.clutter_text.set_line_alignment(Pango.Alignment.RIGHT);
        addChild(this.contentBox, label);
    },

    _addCaption: function (text) {
        let label = this._makeLabel(text, "gospel-caption");
        if (this._rtl())
            label.clutter_text.set_line_alignment(Pango.Alignment.RIGHT);
        addChild(this.contentBox, label);
    },

    _renderNotice: function (text, extraClass) {
        let label = this._makeLabel(text, "gospel-notice");
        label.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
        if (extraClass)
            label.add_style_class_name(extraClass);
        addChild(this.contentBox, label);
    },

    _renderReadings: function () {
        let readings = this._data.readings || [];
        if (readings.length === 0) {
            this._renderNotice(_("No readings were published for this day."));
            return;
        }
        readings.forEach((reading) => {
            this._addHeading(reading.title || reading.reference || "");
            if (reading.reference && reading.reference !== reading.title)
                this._addCaption(reading.reference);
            this._addBody(reading.text);
        });
    },

    _renderGospel: function () {
        let gospel = this._data.gospel;
        if (!gospel || !gospel.text) {
            this._renderNotice(_("No Gospel was published for this day."));
            return;
        }
        this._addHeading(gospel.title || gospel.reference || "");
        if (gospel.reference && gospel.reference !== gospel.title)
            this._addCaption(gospel.reference);
        this._addBody(gospel.text);
    },

    _renderCommentary: function () {
        let commentary = this._data.commentary || {};
        if (!commentary.text) {
            this._renderNotice(_("No commentary was published for this day."));
            return;
        }
        if (commentary.title)
            this._addHeading(commentary.title);

        let attribution = [commentary.author, commentary.source]
            .filter((part) => part && part.length > 0)
            .join(" · ");
        if (attribution)
            this._addCaption(attribution);

        this._addBody(commentary.text);
    },

    _renderPicker: function () {
        if (this._pickerMode === "rite") {
            this._renderNotice(_("Choose a rite"));
            Model.riteList().forEach((rite) => {
                let button = this._makeButton(rite.name, "gospel-langitem", () => this._selectRite(rite.code));
                button.set_x_expand(true);
                if (rite.code === Model.riteForLanguage(this.language).code)
                    button.add_style_class_name("gospel-langitem-active");
                addChild(this.contentBox, button);
            });
            return;
        }

        this._renderNotice(_("Choose a language"));
        Model.languagesForRite(this._pickerRite || Model.riteForLanguage(this.language).code)
            .forEach((entry) => {
                let button = this._makeButton(entry.name, "gospel-langitem", () => {
                    this._selectLanguage(entry.code);
                });
                button.set_x_expand(true);
                if (entry.code === this.language)
                    button.add_style_class_name("gospel-langitem-active");
                addChild(this.contentBox, button);
            });
    },

    /* -------------------------------------------------------------- *
     * Interaction
     * -------------------------------------------------------------- */

    _selectTab: function (name) {
        if (this._pickerMode !== "")
            this._pickerMode = "";
        this._tab = name;
        this._refreshChrome();
        this._render();
        this._scrollToTop();
    },

    _selectRite: function (riteCode) {
        let rite = Model.riteEntry(riteCode);
        if (rite.languages.length === 1) {
            this._selectLanguage(rite.languages[0].code);
            return;
        }
        this._pickerRite = rite.code;
        this._pickerMode = "language";
        this._render();
        this._scrollToTop();
    },

    _selectLanguage: function (code) {
        this.settings.setValue("language", code);
        this._pickerMode = "";
        this._data = null;
        this._error = null;
        this._offset = 0;
        this._refreshChrome();
        this._render();
        this._fetch(false);
    },

    _toggleRitePicker: function () {
        this._pickerMode = this._pickerMode === "rite" ? "" : "rite";
        this._render();
        this._scrollToTop();
    },

    _toggleLanguagePicker: function () {
        if (this._pickerMode === "language") {
            this._pickerMode = "";
        } else {
            this._pickerRite = Model.riteForLanguage(this.language).code;
            this._pickerMode = "language";
        }
        this._render();
        this._scrollToTop();
    },

    _scrollToTop: function () {
        let adjustment = verticalAdjustment(this.scrollView);
        if (adjustment)
            adjustment.set_value(adjustment.get_lower());
    },

    _scrollBy: function (amount) {
        let adjustment = verticalAdjustment(this.scrollView);
        if (!adjustment)
            return;
        let step = amount * Math.max(40, adjustment.get_page_size() / 6);
        let target = adjustment.get_value() + step;
        let ceiling = Math.max(adjustment.get_lower(),
                               adjustment.get_upper() - adjustment.get_page_size());
        adjustment.set_value(Math.min(ceiling, Math.max(adjustment.get_lower(), target)));
    },

    _copyCurrentTab: function () {
        if (!this._data)
            return;
        let index = 0;
        if (this._tab === "gospel")
            index = 1;
        else if (this._tab === "commentary")
            index = 2;
        this._copyText(Model.copyText(this._data, index));
    },

    _isCopyKey: function (event) {
        let symbol = event.get_key_symbol();
        let state = event.get_state();
        let ctrl = false;
        try {
            ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        } catch (e) {
            try {
                ctrl = (state & Clutter.ControlMask) !== 0;
            } catch (e2) {
                ctrl = false;
            }
        }
        if (!ctrl)
            return false;
        return symbol === Clutter.KEY_c || symbol === Clutter.KEY_C ||
               symbol === Clutter.KEY_Insert;
    },

    _copyText: function (text) {
        if (!text)
            return;
        try {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
        } catch (e) {
            try {
                St.Clipboard.get_default().set_text(text);
            } catch (e2) {
                global.logError(UUID + ": clipboard unavailable: " + e2);
            }
        }
    },

    _onKeyPress: function (actor, event) {
        let symbol = event.get_key_symbol();

        switch (symbol) {
            case Clutter.KEY_1:
            case Clutter.KEY_KP_1:
                this._selectTab("readings");
                return Clutter.EVENT_STOP;
            case Clutter.KEY_2:
            case Clutter.KEY_KP_2:
                this._selectTab("gospel");
                return Clutter.EVENT_STOP;
            case Clutter.KEY_3:
            case Clutter.KEY_KP_3:
                this._selectTab("commentary");
                return Clutter.EVENT_STOP;
            case Clutter.KEY_j:
                this._scrollBy(1);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_k:
                this._scrollBy(-1);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_r:
                this._toggleRitePicker();
                return Clutter.EVENT_STOP;
            case Clutter.KEY_u:
                this._fetch(true);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_c:
                this._copyCurrentTab();
                return Clutter.EVENT_STOP;
            case Clutter.KEY_l:
                this._toggleLanguagePicker();
                return Clutter.EVENT_STOP;
            case Clutter.KEY_bracketleft:
                this._stepDay(-1);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_bracketright:
                this._stepDay(1);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_t:
                if (this._offset !== 0) {
                    this._offset = 0;
                    this._data = null;
                    this._refreshChrome();
                    this._fetch(false);
                }
                return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    },

    _onMenuOpened: function () {
        /* Honour "no network until a language is chosen". */
        if (!this.language) {
            this._pickerMode = "rite";
            this._render();
            return;
        }
        if (!this._data && !this._fetching && this._pickerMode === "")
            this._fetch(false);
    },

    on_applet_clicked: function () {
        this.menu.toggle();
    },

    on_orientation_changed: function (orientation) {
        this._orientation = orientation;
        if (this.menu && typeof this.menu.setOrientation === "function")
            this.menu.setOrientation(orientation);
    },

    on_panel_height_changed: function () {
        this._applyPanelIcon();
    },

    /* -------------------------------------------------------------- *
     * Timers and teardown
     * -------------------------------------------------------------- */

    _scheduleMidnightRefresh: function () {
        if (this._midnightId) {
            Mainloop.source_remove(this._midnightId);
            this._midnightId = 0;
        }

        let now = new Date();
        let nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 30);
        let seconds = Math.max(60, Math.round((nextDay.getTime() - now.getTime()) / 1000));

        this._midnightId = Mainloop.timeout_add_seconds(seconds, () => {
            this._midnightId = 0;
            this._offset = 0;
            this._data = null;
            this._error = null;
            this._refreshChrome();
            this._render();
            if (this.language)
                this._fetch(false);
            this._pruneCache();
            this._scheduleMidnightRefresh();
            return false;   // one-shot; rescheduled above
        });
    },

    on_applet_removed_from_panel: function () {
        if (this._midnightId) {
            Mainloop.source_remove(this._midnightId);
            this._midnightId = 0;
        }
        if (this.settings)
            this.settings.finalize();
    }
};

function main(metadata, orientation, panel_height, instance_id) {
    return new MyApplet(metadata, orientation, panel_height, instance_id);
}
