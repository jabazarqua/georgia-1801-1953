(function () {
  "use strict";

  const STORAGE_KEY = "georgia_history_reader_v1";

  const CATEGORY_COLORS = {
    georgia: "#7a222d",
    treaty: "#2d6247",
    war: "#c85a32",
    empire: "#244b5a"
  };

  const RING_META = {
    georgia: { label: "🇬🇪 საქართველო", cls: "ring-georgia" },
    neighborhood: { label: "🧭 სამეზობლო და იმპერიული რკალი", cls: "ring-neighborhood" },
    world: { label: "🌐 მსოფლიო კონტექსტი", cls: "ring-world" }
  };

  const state = {
    data: null,
    view: "reader",
    activeChapterId: "ch_1",
    timelineRing: "all",
    atlasChapterFilter: "all",
    searchQuery: "",
    prefs: {
      size: "md",
      paper: "ivory",
      font: "serif"
    },
    progress: {
      readChapters: [],
      lastChapterId: null,
      lastScrollY: 0
    },
    inlineMap: null,
    atlasMap: null,
    atlasLayer: null
  };

  function loadStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed.prefs) {
        state.prefs = Object.assign({}, state.prefs, parsed.prefs);
      }
      if (parsed.progress) {
        state.progress = Object.assign({}, state.progress, parsed.progress);
      }
    } catch (_) {
      // Ignore corrupted localStorage
    }
  }

  function saveStorage() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          prefs: state.prefs,
          progress: state.progress
        })
      );
    } catch (_) {
      // Ignore quota errors
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function countChapterWords(ch) {
    let total = 0;
    ch.sections.forEach((s) => {
      s.paragraphs.forEach((p) => {
        total += p.trim().split(/\s+/).length;
      });
    });
    total += (ch.thesis || "").trim().split(/\s+/).length;
    total += (ch.historiography_box?.synthesis_ka || "").trim().split(/\s+/).length;
    return total;
  }

  function applyPrefs() {
    document.body.dataset.size = state.prefs.size;
    document.body.dataset.paper = state.prefs.paper;
    document.body.dataset.font = state.prefs.font;

    document.querySelectorAll("#reading-toolbar .seg-btn").forEach((btn) => {
      if (btn.dataset.size) {
        btn.classList.toggle("is-active", btn.dataset.size === state.prefs.size);
      }
      if (btn.dataset.paper) {
        btn.classList.toggle("is-active", btn.dataset.paper === state.prefs.paper);
      }
      if (btn.dataset.font) {
        btn.classList.toggle("is-active", btn.dataset.font === state.prefs.font);
      }
    });
  }

  function updateOverallProgressUI() {
    const total = state.data.chapters.length;
    const done = state.progress.readChapters.length;
    const el = document.getElementById("overall-progress-text");
    if (el) {
      el.textContent = `${done} / ${total} თავი წაკითხული`;
    }
  }

  function renderHeaderMeta() {
    const meta = state.data.meta;
    document.getElementById("app-title").textContent = meta.title;
    document.getElementById("app-subtitle").textContent = meta.subtitle;
    document.getElementById("app-overview").textContent = meta.overview;

    const chips = document.getElementById("overview-sources-chips");
    chips.innerHTML = meta.sources_catalog
      .map(
        (s) =>
          `<span class="source-chip">${escapeHtml(s.title)} (${s.language === "ka" ? "ქარ" : "ENG"})</span>`
      )
      .join("");
  }

  function renderTOC() {
    const list = document.getElementById("toc-list");
    const chapters = state.data.chapters;

    list.innerHTML = chapters
      .map((ch) => {
        const isActive = ch.id === state.activeChapterId;
        const isDone = state.progress.readChapters.includes(ch.id);
        const sublinks = isActive
          ? `<div class="toc-sublinks">
              ${ch.sections
                .map((s) => {
                  const label =
                    s.ring === "georgia"
                      ? "საქართველო"
                      : s.ring === "neighborhood"
                      ? "სამეზობლო"
                      : "მსოფლიო";
                  return `<button type="button" class="toc-sublink" data-jump="${escapeHtml(s.id)}">${label}</button>`;
                })
                .join("")}
              <button type="button" class="toc-sublink" data-jump="sec-quotes">ციტატები</button>
              <button type="button" class="toc-sublink" data-jump="sec-map">რუკა</button>
            </div>`
          : "";

        return `
          <div>
            <button type="button" class="toc-item-btn ${isActive ? "is-active" : ""}" data-ch="${escapeHtml(ch.id)}">
              <span class="toc-item-top">
                <span>თავი ${escapeHtml(ch.number)} • ${escapeHtml(ch.period)}</span>
                ${isDone ? '<span class="toc-item-done">✓</span>' : ""}
              </span>
              <span class="toc-item-title">${escapeHtml(ch.title)}</span>
            </button>
            ${sublinks}
          </div>
        `;
      })
      .join("");

    const activeIdx = chapters.findIndex((c) => c.id === state.activeChapterId);
    const activeCh = chapters[activeIdx] || chapters[0];
    document.getElementById("mobile-chapter-num").textContent = `${activeCh.number} / VIII`;
    document.getElementById("btn-mobile-prev").disabled = activeIdx <= 0;
    document.getElementById("btn-mobile-next").disabled = activeIdx >= chapters.length - 1;
  }

  function destroyInlineMap() {
    if (state.inlineMap) {
      state.inlineMap.remove();
      state.inlineMap = null;
    }
  }

  function addBasemapLayers(map) {
    let fallbackApplied = false;
    const baseLayer = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      {
        attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ",
        maxZoom: 16
      }
    ).addTo(map);

    const refLayer = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      {
        opacity: 0.65,
        maxZoom: 16
      }
    ).addTo(map);

    baseLayer.on("tileerror", () => {
      if (fallbackApplied || !map) return;
      fallbackApplied = true;
      map.removeLayer(baseLayer);
      map.removeLayer(refLayer);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 18
      }).addTo(map);
    });
  }

  function initInlineMap(ch) {
    destroyInlineMap();
    const mapEl = document.getElementById("chapter-mini-map");
    if (!mapEl || typeof L === "undefined") return;

    const map = L.map(mapEl, {
      center: ch.map_center || [41.8, 43.8],
      zoom: ch.map_zoom || 6,
      scrollWheelZoom: false
    });

    addBasemapLayers(map);

    const bounds = [];
    ch.map_nodes.forEach((n) => {
      const color = CATEGORY_COLORS[n.category] || CATEGORY_COLORS.georgia;
      const marker = L.circleMarker([n.lat, n.lng], {
        radius: 8,
        fillColor: color,
        color: "#ffffff",
        weight: 2,
        opacity: 1,
        fillOpacity: 0.9
      }).addTo(map);
      marker.bindPopup(
        `<strong>${escapeHtml(n.name_ka)}</strong><br><small>${escapeHtml(n.year)}</small><p style="margin:4px 0 0">${escapeHtml(n.detail_ka)}</p>`
      );
      bounds.push([n.lat, n.lng]);
    });

    if (bounds.length > 1) {
      map.fitBounds(bounds, { padding: [26, 26], maxZoom: 8 });
    }
    state.inlineMap = map;
    setTimeout(() => map.invalidateSize(), 120);
  }

  function renderActiveChapter(scrollToTop = true, anchorId = null) {
    destroyInlineMap();
    const chapters = state.data.chapters;
    const idx = chapters.findIndex((c) => c.id === state.activeChapterId);
    const ch = chapters[idx >= 0 ? idx : 0];
    state.activeChapterId = ch.id;

    const words = countChapterWords(ch);
    const minutes = Math.max(4, Math.round(words / 160));
    const isRead = state.progress.readChapters.includes(ch.id);

    const prevCh = idx > 0 ? chapters[idx - 1] : null;
    const nextCh = idx < chapters.length - 1 ? chapters[idx + 1] : null;

    const sectionsHtml = ch.sections
      .map((sec, sIdx) => {
        const ringInfo = RING_META[sec.ring] || RING_META.georgia;
        return `
          <section id="${escapeHtml(sec.id)}" class="narrative-section ${sIdx === 0 ? "is-lead" : ""}">
            <span class="ring-badge ${ringInfo.cls}">${ringInfo.label}</span>
            <h3 class="section-heading">${escapeHtml(sec.heading)}</h3>
            <div class="prose-body">
              ${sec.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}
            </div>
          </section>
        `;
      })
      .join("");

    const quotesHtml = ch.verified_quotes
      .map((q) => {
        const isKa = q.language === "ka";
        return `
          <article class="quote-card" data-lang="${escapeHtml(q.language)}">
            <div class="quote-badges">
              <span class="lang-pill ${isKa ? "lang-ka" : "lang-en"}">
                ${isKa ? "ქართული წყარო — ორიგინალი" : "English Source — Original Text"}
              </span>
              <span class="verify-pill">✓ ${escapeHtml(q.verification)}</span>
            </div>
            <blockquote class="quote-blockquote" lang="${escapeHtml(q.language)}">
              „${escapeHtml(q.quote)}“
            </blockquote>
            <div class="quote-source">${escapeHtml(q.source_title)}</div>
            <p class="quote-context">${escapeHtml(q.context_ka)}</p>
          </article>
        `;
      })
      .join("");

    const figuresHtml = ch.key_figures
      .map(
        (f) => `
        <div class="figure-card">
          <div class="figure-head">
            <span class="figure-name">${escapeHtml(f.name)}</span>
            <span class="figure-years">${escapeHtml(f.years)}</span>
          </div>
          <p class="figure-role">${escapeHtml(f.role_ka)}</p>
        </div>
      `
      )
      .join("");

    const container = document.getElementById("chapter-reader");
    container.innerHTML = `
      <div class="chapter-inner">
        <div class="chapter-meta-top">
          <span class="chapter-num-badge">თავი ${escapeHtml(ch.number)} / VIII</span>
          <span class="chapter-period-badge">${escapeHtml(ch.period)}</span>
          <span class="chapter-readtime">~${words} სიტყვა • ~${minutes} წთ საკითხავი</span>
        </div>

        <h2 class="chapter-title">${escapeHtml(ch.title)}</h2>
        <p class="chapter-subtitle">${escapeHtml(ch.subtitle)}</p>

        <div class="chapter-thesis-box">${escapeHtml(ch.thesis)}</div>

        <div class="metrics-strip">
          ${ch.key_metrics_strip
            .map(
              (m) => `
            <div class="metric-pill">
              <span class="metric-label">${escapeHtml(m.label)}</span>
              <span class="metric-value">${escapeHtml(m.value)}</span>
            </div>
          `
            )
            .join("")}
        </div>

        <div class="chapter-jump-pills">
          ${ch.sections
            .map((s) => {
              const r = RING_META[s.ring];
              return `<button type="button" class="jump-pill" data-jump="${escapeHtml(s.id)}">${r.label}</button>`;
            })
            .join("")}
          <button type="button" class="jump-pill" data-jump="sec-quotes">📜 ორიგინალი ციტატები (${ch.verified_quotes.length})</button>
          <button type="button" class="jump-pill" data-jump="sec-map">🗺️ ეპოქის რუკა (${ch.map_nodes.length})</button>
        </div>

        ${sectionsHtml}

        <section id="sec-quotes" class="quotes-section">
          <h3 class="subsection-title">პირველწყაროებისა და ისტორიოგრაფიის ხმები</h3>
          <p class="subsection-lead">
            რეთრივალის სიზუსტის დასაცავად ქართული წყაროების ამონარიდები მოცემულია ქართულად, ხოლო ინგლისური მონოგრაფიების — ორიგინალ ინგლისურ ენაზე.
          </p>
          <div class="quotes-stack">${quotesHtml}</div>
        </section>

        <section class="historiography-card">
          <p class="historiography-question">${escapeHtml(ch.historiography_box.question_ka)}</p>
          <p class="historiography-body">${escapeHtml(ch.historiography_box.synthesis_ka)}</p>
          <div class="sources-chips">
            ${ch.historiography_box.sources_cited
              .map((sc) => `<span class="source-chip">${escapeHtml(sc)}</span>`)
              .join("")}
          </div>
        </section>

        <section>
          <h3 class="subsection-title">ეპოქის საკვანძო ფიგურები</h3>
          <div class="figures-grid">${figuresHtml}</div>
        </section>

        <details id="sec-map" class="inline-map-drawer">
          <summary>
            <span>🗺️ თავი ${escapeHtml(ch.number)}-ის გეოგრაფიული კერები (${ch.map_nodes.length} წერტილი)</span>
            <span class="summary-hint">რუკის გახსნა / დახურვა</span>
          </summary>
          <div class="inline-map-wrap">
            <div id="chapter-mini-map" class="chapter-mini-map"></div>
            <div class="chapter-nodes-list">
              ${ch.map_nodes
                .map(
                  (n) => `
                <div class="node-mini-item">
                  <strong>${escapeHtml(n.name_ka)}</strong> (${escapeHtml(n.year)})<br />
                  <span>${escapeHtml(n.detail_ka)}</span>
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        </details>

        <div class="chapter-footer-actions">
          <button type="button" id="btn-mark-read" class="btn-mark-read ${isRead ? "is-done" : ""}">
            ${isRead ? "✓ წაკითხულად მონიშნულია" : "მონიშნე წაკითხულად"}
          </button>
          <span class="chapter-readtime">თავი ${escapeHtml(ch.number)} დასასრული</span>
        </div>

        <div class="chapter-prev-next">
          <button type="button" class="nav-book-card" data-nav-ch="${prevCh ? escapeHtml(prevCh.id) : ""}" ${!prevCh ? "disabled" : ""}>
            <span class="nav-book-dir">← წინა თავი</span>
            <span class="nav-book-title">${prevCh ? `თავი ${escapeHtml(prevCh.number)}: ${escapeHtml(prevCh.title)}` : "წიგნის დასაწყისი"}</span>
          </button>
          <button type="button" class="nav-book-card is-next" data-nav-ch="${nextCh ? escapeHtml(nextCh.id) : ""}" ${!nextCh ? "disabled" : ""}>
            <span class="nav-book-dir">შემდეგი თავი →</span>
            <span class="nav-book-title">${nextCh ? `თავი ${escapeHtml(nextCh.number)}: ${escapeHtml(nextCh.title)}` : "წიგნის დასასრული"}</span>
          </button>
        </div>
      </div>
    `;

    renderTOC();

    document.getElementById("sec-map").addEventListener("toggle", (e) => {
      if (e.target.open) {
        initInlineMap(ch);
      }
    });

    document.getElementById("btn-mark-read").addEventListener("click", () => {
      const list = state.progress.readChapters;
      if (list.includes(ch.id)) {
        state.progress.readChapters = list.filter((id) => id !== ch.id);
      } else {
        state.progress.readChapters = [...list, ch.id];
      }
      saveStorage();
      updateOverallProgressUI();
      renderActiveChapter(false);
    });

    container.querySelectorAll("[data-nav-ch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.navCh;
        if (!id) return;
        state.activeChapterId = id;
        state.progress.lastChapterId = id;
        state.progress.lastScrollY = 0;
        saveStorage();
        renderActiveChapter(true);
      });
    });

    container.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => jumpToElement(btn.dataset.jump));
    });

    if (anchorId) {
      setTimeout(() => jumpToElement(anchorId), 60);
    } else if (scrollToTop) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function jumpToElement(elId) {
    const target = document.getElementById(elId);
    if (!target) return;
    if (elId === "sec-map" && target.tagName === "DETAILS") {
      target.open = true;
    }
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderTimeline() {
    const container = document.getElementById("timeline-epochs-container");
    const ringFilter = state.timelineRing;

    container.innerHTML = state.data.chapters
      .map((ch) => {
        const ringsToShow =
          ringFilter === "all" ? ["georgia", "neighborhood", "world"] : [ringFilter];

        const colsHtml = ringsToShow
          .map((ring) => {
            const events = ch.timeline_events.filter((ev) => ev.ring === ring);
            const heading =
              ring === "georgia"
                ? "🇬🇪 საქართველო"
                : ring === "neighborhood"
                ? "🧭 სამეზობლო"
                : "🌐 მსოფლიო";
            const colCls =
              ring === "georgia"
                ? "col-georgia"
                : ring === "neighborhood"
                ? "col-neighborhood"
                : "col-world";

            return `
              <div>
                <div class="timeline-col-head ${colCls}">${heading}</div>
                ${
                  events.length
                    ? events
                        .map(
                          (ev) => `
                        <div class="timeline-event-card" data-open-ch="${escapeHtml(ch.id)}">
                          <div class="te-year">${escapeHtml(ev.year)}</div>
                          <div class="te-title">${escapeHtml(ev.title_ka)}</div>
                          <p class="te-detail">${escapeHtml(ev.detail_ka)}</p>
                        </div>
                      `
                        )
                        .join("")
                    : `<p class="te-detail" style="opacity:0.65;padding:6px 4px">ამ ეპოქაში ძირითადი აქცენტი სხვა რკალებზეა.</p>`
                }
              </div>
            `;
          })
          .join("");

        return `
          <section class="timeline-epoch-block">
            <div class="timeline-epoch-header">
              <h3>თავი ${escapeHtml(ch.number)} (${escapeHtml(ch.period)}) — ${escapeHtml(ch.title)}</h3>
              <button type="button" class="btn-open-chapter" data-open-ch="${escapeHtml(ch.id)}">
                წაკითხვა →
              </button>
            </div>
            <div class="timeline-3col" style="${
              ringFilter !== "all" ? "grid-template-columns: 1fr;" : ""
            }">
              ${colsHtml}
            </div>
          </section>
        `;
      })
      .join("");

    container.querySelectorAll("[data-open-ch]").forEach((el) => {
      el.addEventListener("click", () => {
        state.activeChapterId = el.dataset.openCh;
        switchView("reader");
        renderActiveChapter(true);
      });
    });
  }

  function initOrUpdateAtlasMap() {
    const mapEl = document.getElementById("atlas-map");
    if (!mapEl || typeof L === "undefined") return;

    if (!state.atlasMap) {
      state.atlasMap = L.map(mapEl, {
        center: [41.7, 43.8],
        zoom: 6,
        scrollWheelZoom: false
      });
      addBasemapLayers(state.atlasMap);
      state.atlasLayer = L.layerGroup().addTo(state.atlasMap);
    }

    state.atlasLayer.clearLayers();
    const filter = state.atlasChapterFilter;
    const chapters =
      filter === "all"
        ? state.data.chapters
        : state.data.chapters.filter((c) => c.id === filter);

    const bounds = [];
    chapters.forEach((ch) => {
      ch.map_nodes.forEach((n) => {
        const color = CATEGORY_COLORS[n.category] || CATEGORY_COLORS.georgia;
        const marker = L.circleMarker([n.lat, n.lng], {
          radius: 8,
          fillColor: color,
          color: "#ffffff",
          weight: 2,
          opacity: 1,
          fillOpacity: 0.9
        });
        marker.bindPopup(
          `<strong>${escapeHtml(n.name_ka)}</strong><br><small>თავი ${escapeHtml(ch.number)} • ${escapeHtml(n.year)}</small><p style="margin:4px 0 6px">${escapeHtml(n.detail_ka)}</p><button type="button" onclick="window.__openChapterFromMap('${escapeHtml(ch.id)}')" style="border:1px solid #7a222d;background:#f7eaec;color:#58151e;padding:4px 8px;border-radius:6px;cursor:pointer;font-weight:700">თავის გახსნა</button>`
        );
        marker.addTo(state.atlasLayer);
        bounds.push([n.lat, n.lng]);
      });
    });

    if (bounds.length > 0) {
      state.atlasMap.fitBounds(bounds, { padding: [30, 30], maxZoom: 8 });
    }
    setTimeout(() => state.atlasMap.invalidateSize(), 120);
  }

  window.__openChapterFromMap = function (chId) {
    state.activeChapterId = chId;
    switchView("reader");
    renderActiveChapter(true);
  };

  function populateAtlasFilter() {
    const sel = document.getElementById("atlas-epoch-filter");
    sel.innerHTML =
      `<option value="all">ყველა ეპოქა (I–VIII, 1783–1953)</option>` +
      state.data.chapters
        .map(
          (ch) =>
            `<option value="${escapeHtml(ch.id)}">თავი ${escapeHtml(ch.number)} (${escapeHtml(ch.period)}): ${escapeHtml(ch.title)}</option>`
        )
        .join("");
    sel.value = state.atlasChapterFilter;
  }

  function highlightSnippet(text, query) {
    const idx = text.toLowerCase().indexOf(query.toLowerCase());
    if (idx === -1) return escapeHtml(text.slice(0, 220)) + "...";
    const start = Math.max(0, idx - 70);
    const end = Math.min(text.length, idx + query.length + 130);
    const prefix = start > 0 ? "..." : "";
    const suffix = end < text.length ? "..." : "";
    const before = escapeHtml(text.slice(start, idx));
    const match = escapeHtml(text.slice(idx, idx + query.length));
    const after = escapeHtml(text.slice(idx + query.length, end));
    return `${prefix}${before}<mark>${match}</mark>${after}${suffix}`;
  }

  function renderSearchResults() {
    const q = state.searchQuery.trim();
    const out = document.getElementById("search-results");
    const clearBtn = document.getElementById("btn-clear-search");
    clearBtn.classList.toggle("is-hidden", !q);

    if (q.length < 2) {
      out.innerHTML = `<p class="te-detail">სრული ტექსტური ძიებისთვის ჩაწერეთ მინიმუმ 2 სიმბოლო (იძებნება როგორც ქართულ თავებში, ისე ქართულ და ინგლისურ ვერიფიცირებულ ციტატებში).</p>`;
      return;
    }

    const ql = q.toLowerCase();
    const hits = [];

    state.data.chapters.forEach((ch) => {
      ch.sections.forEach((sec) => {
        sec.paragraphs.forEach((p) => {
          if (p.toLowerCase().includes(ql)) {
            hits.push({
              chId: ch.id,
              anchor: sec.id,
              meta: `თავი ${ch.number} (${ch.period}) • ${sec.ring_label}`,
              html: highlightSnippet(p, q)
            });
          }
        });
      });

      ch.verified_quotes.forEach((vq) => {
        if (
          vq.quote.toLowerCase().includes(ql) ||
          vq.context_ka.toLowerCase().includes(ql) ||
          vq.source_title.toLowerCase().includes(ql)
        ) {
          const textToShow = vq.quote.toLowerCase().includes(ql) ? vq.quote : vq.context_ka;
          hits.push({
            chId: ch.id,
            anchor: "sec-quotes",
            meta: `თავი ${ch.number} • ვერიფიცირებული ციტატა (${vq.language.toUpperCase()}) — ${vq.source_title}`,
            html: highlightSnippet(textToShow, q)
          });
        }
      });
    });

    if (hits.length === 0) {
      out.innerHTML = `<p class="te-detail">„${escapeHtml(q)}“ არ მოიძებნა. სცადეთ სხვა სიტყვა ან ფუძე.</p>`;
      return;
    }

    out.innerHTML =
      `<p class="te-detail">ნაპოვნია ${hits.length} დამთხვევა (ნაჩვენებია პირველი ${Math.min(30, hits.length)}):</p>` +
      hits
        .slice(0, 30)
        .map(
          (h) => `
          <div class="search-hit" data-hit-ch="${escapeHtml(h.chId)}" data-hit-anchor="${escapeHtml(h.anchor)}">
            <div class="search-hit-meta">${escapeHtml(h.meta)}</div>
            <p class="search-hit-snippet">${h.html}</p>
          </div>
        `
        )
        .join("");

    out.querySelectorAll(".search-hit").forEach((el) => {
      el.addEventListener("click", () => {
        state.activeChapterId = el.dataset.hitCh;
        switchView("reader");
        renderActiveChapter(false, el.dataset.hitAnchor);
      });
    });
  }

  function renderSourcesLedger() {
    const counts = {};
    state.data.chapters.forEach((ch) => {
      ch.verified_quotes.forEach((q) => {
        counts[q.source_id] = (counts[q.source_id] || 0) + 1;
      });
    });

    const el = document.getElementById("sources-ledger");
    el.innerHTML = state.data.meta.sources_catalog
      .map((s) => {
        const qCount = counts[s.source_id] || 0;
        const langBadge =
          s.language === "ka"
            ? '<span class="lang-pill lang-ka">ქართული</span>'
            : '<span class="lang-pill lang-en">English</span>';
        return `
          <article class="source-ledger-card">
            <div class="source-ledger-top">
              ${langBadge}
              <span class="verify-pill">${qCount} ვერიფ. ციტატა</span>
            </div>
            <h3 class="source-ledger-title">${escapeHtml(s.title)}</h3>
            <p class="source-ledger-note">${escapeHtml(s.role_note_ka)}</p>
          </article>
        `;
      })
      .join("");
  }

  function switchView(nextView) {
    state.view = nextView;
    document.querySelectorAll(".view-tab").forEach((tab) => {
      const active = tab.dataset.view === nextView;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-pressed", active ? "true" : "false");
    });

    document.getElementById("reader-view").classList.toggle("is-hidden", nextView !== "reader");
    document.getElementById("mobile-reader-bar").classList.toggle("is-hidden", nextView !== "reader");
    document.getElementById("timeline-view").classList.toggle("is-hidden", nextView !== "timeline");
    document.getElementById("atlas-view").classList.toggle("is-hidden", nextView !== "atlas");

    if (nextView === "atlas") {
      initOrUpdateAtlasMap();
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function setMobileTocOpen(open) {
    document.getElementById("toc-sidebar").classList.toggle("is-open", open);
    document.getElementById("toc-backdrop").classList.toggle("is-hidden", !open);
  }

  function wireEvents() {
    document.querySelectorAll(".view-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
    });

    const toolbar = document.getElementById("reading-toolbar");
    const toggleBtn = document.getElementById("btn-toggle-settings");
    const mobileAaBtn = document.getElementById("btn-mobile-aa");
    function toggleToolbar() {
      const hidden = toolbar.classList.toggle("is-hidden");
      toggleBtn.setAttribute("aria-expanded", hidden ? "false" : "true");
      mobileAaBtn.setAttribute("aria-expanded", hidden ? "false" : "true");
    }
    toggleBtn.addEventListener("click", toggleToolbar);
    mobileAaBtn.addEventListener("click", toggleToolbar);

    document.querySelectorAll("#reading-toolbar .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.size) state.prefs.size = btn.dataset.size;
        if (btn.dataset.paper) state.prefs.paper = btn.dataset.paper;
        if (btn.dataset.font) state.prefs.font = btn.dataset.font;
        applyPrefs();
        saveStorage();
      });
    });

    // TOC clicks (delegated)
    document.getElementById("toc-list").addEventListener("click", (e) => {
      const chBtn = e.target.closest("[data-ch]");
      if (chBtn) {
        state.activeChapterId = chBtn.dataset.ch;
        state.progress.lastChapterId = state.activeChapterId;
        state.progress.lastScrollY = 0;
        saveStorage();
        setMobileTocOpen(false);
        renderActiveChapter(true);
        return;
      }
      const subBtn = e.target.closest("[data-jump]");
      if (subBtn) {
        setMobileTocOpen(false);
        jumpToElement(subBtn.dataset.jump);
      }
    });

    document.getElementById("btn-mobile-toc").addEventListener("click", () => setMobileTocOpen(true));
    document.getElementById("btn-close-toc").addEventListener("click", () => setMobileTocOpen(false));
    document.getElementById("toc-backdrop").addEventListener("click", () => setMobileTocOpen(false));

    document.getElementById("btn-mobile-prev").addEventListener("click", () => {
      const chapters = state.data.chapters;
      const idx = chapters.findIndex((c) => c.id === state.activeChapterId);
      if (idx > 0) {
        state.activeChapterId = chapters[idx - 1].id;
        renderActiveChapter(true);
      }
    });

    document.getElementById("btn-mobile-next").addEventListener("click", () => {
      const chapters = state.data.chapters;
      const idx = chapters.findIndex((c) => c.id === state.activeChapterId);
      if (idx < chapters.length - 1) {
        state.activeChapterId = chapters[idx + 1].id;
        renderActiveChapter(true);
      }
    });

    // Timeline ring filter
    document.getElementById("timeline-ring-filters").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-ring]");
      if (!btn) return;
      state.timelineRing = btn.dataset.ring;
      document.querySelectorAll("#timeline-ring-filters .filter-chip").forEach((c) => {
        c.classList.toggle("is-active", c.dataset.ring === state.timelineRing);
      });
      renderTimeline();
    });

    // Atlas filter & search
    document.getElementById("atlas-epoch-filter").addEventListener("change", (e) => {
      state.atlasChapterFilter = e.target.value;
      initOrUpdateAtlasMap();
    });

    const searchInput = document.getElementById("search-input");
    searchInput.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderSearchResults();
    });

    document.getElementById("btn-clear-search").addEventListener("click", () => {
      state.searchQuery = "";
      searchInput.value = "";
      renderSearchResults();
    });

    // Install modal
    const modal = document.getElementById("install-modal");
    document.getElementById("btn-install-app").addEventListener("click", () => modal.classList.remove("is-hidden"));
    document.getElementById("btn-close-install-modal").addEventListener("click", () => modal.classList.add("is-hidden"));
    modal.addEventListener("click", (e) => {
      if (e.target === modal) modal.classList.add("is-hidden");
    });

    // Scroll progress + bookmark save
    let scrollTimer = null;
    window.addEventListener("scroll", () => {
      const doc = document.documentElement;
      const maxScroll = doc.scrollHeight - window.innerHeight;
      const pct = maxScroll > 0 ? Math.min(100, Math.max(0, (window.scrollY / maxScroll) * 100)) : 0;
      document.getElementById("reading-progress-fill").style.width = `${pct}%`;

      if (state.view === "reader") {
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => {
          state.progress.lastChapterId = state.activeChapterId;
          state.progress.lastScrollY = Math.round(window.scrollY);
          saveStorage();
        }, 350);
      }
    });

    // Keyboard chapter navigation
    window.addEventListener("keydown", (e) => {
      if (state.view !== "reader") return;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
      const chapters = state.data.chapters;
      const idx = chapters.findIndex((c) => c.id === state.activeChapterId);
      if (e.key === "ArrowLeft" && idx > 0) {
        state.activeChapterId = chapters[idx - 1].id;
        renderActiveChapter(true);
      } else if (e.key === "ArrowRight" && idx < chapters.length - 1) {
        state.activeChapterId = chapters[idx + 1].id;
        renderActiveChapter(true);
      }
    });
  }

  function setupResumeBanner() {
    const savedId = state.progress.lastChapterId;
    const savedY = state.progress.lastScrollY || 0;
    if (!savedId || (savedId === "ch_1" && savedY < 160)) return;

    const ch = state.data.chapters.find((c) => c.id === savedId);
    if (!ch) return;

    const banner = document.getElementById("resume-banner");
    document.getElementById("resume-label").textContent = `თავი ${ch.number} (${ch.period}) — ${ch.title}`;
    banner.classList.remove("is-hidden");

    document.getElementById("btn-resume-go").addEventListener("click", () => {
      banner.classList.add("is-hidden");
      state.activeChapterId = ch.id;
      switchView("reader");
      renderActiveChapter(false);
      setTimeout(() => window.scrollTo({ top: savedY, behavior: "smooth" }), 90);
    });

    document.getElementById("btn-resume-dismiss").addEventListener("click", () => {
      banner.classList.add("is-hidden");
    });
  }

  function registerSW() {
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  async function init() {
    loadStorage();
    applyPrefs();

    if (window.GEORGIA_HISTORY_DATA) {
      state.data = window.GEORGIA_HISTORY_DATA;
    } else {
      const res = await fetch("./history_data.json");
      state.data = await res.json();
    }

    renderHeaderMeta();
    updateOverallProgressUI();
    renderActiveChapter(false);
    renderTimeline();
    populateAtlasFilter();
    renderSearchResults();
    renderSourcesLedger();
    wireEvents();
    setupResumeBanner();
    registerSW();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
