/* Connects the relief map (terrain.js) with the page: camera, labels, route and theme. */

import { createTerrain } from "./terrain.js";

const stage = document.querySelector("[data-stage]");
const view = stage.querySelector("[data-stage-view]");
const canvas = stage.querySelector("canvas");
const poster = stage.querySelector(".stage-poster");
const heroText = stage.querySelector(".hero-grid");
const labelLayer = stage.querySelector("[data-labels]");
const still = window.matchMedia("(prefers-reduced-motion: reduce)");
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");

const theme = () =>
  document.documentElement.dataset.theme || (prefersDark.matches ? "dark" : "light");

/* One camera per shot: 0 = hero, 1 to 3 = the steps of the approach. */
const WIDE = [
  { x: -1.4, z: 1.6, y: 0.8, dist: 40, azimuth: 200, pitch: 25, fov: 32, shiftX: 0, shiftY: -0.36 },
  { x: -4.6, z: 0.6, y: 1.2, dist: 27, azimuth: 228, pitch: 26, fov: 32, shiftX: 0.42, shiftY: -0.06 },
  { x: -4.6, z: 0.6, y: 1.2, dist: 25, azimuth: 286, pitch: 34, fov: 32, shiftX: 0.38, shiftY: -0.04 },
  { x: -4.6, z: 0.6, y: 1.0, dist: 33, azimuth: 360, pitch: 76, fov: 32, shiftX: 0.42, shiftY: 0 },
];
const TALL = [
  { x: -5.4, z: 1.2, y: 0.8, dist: 56, azimuth: 204, pitch: 27, fov: 38, shiftX: 0, shiftY: -0.5 },
  { x: -4.8, z: 0.4, y: 1.2, dist: 46, azimuth: 245, pitch: 40, fov: 38, shiftX: 0, shiftY: 0.32 },
  { x: -4.8, z: 0.4, y: 1.2, dist: 41, azimuth: 286, pitch: 42, fov: 38, shiftX: 0, shiftY: 0.3 },
  { x: -4.8, z: 0.4, y: 1.0, dist: 52, azimuth: 270, pitch: 78, fov: 38, shiftX: 0, shiftY: 0.31 },
];

/* Size of the pre-rendered posters and the height at which their mountains begin. */
const POSTERS = {
  wide: { width: 1600, height: 1000, skyline: 355 },
  tall: { width: 430, height: 932, skyline: 447 },
};

const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (t) => t * t * (3 - 2 * t);

/*
 * The mountains always begin below the hero text. If that leaves too little room for
 * the map, it starts lower and moves up with the page for the first `late` pixels.
 */
const measureHero = () => {
  const { clientWidth: width, clientHeight: height } = view;
  const tall = width < height * 0.95;
  const horizon = tall ? 0.34 : 0.59;
  const textBottom = heroText.getBoundingClientRect().bottom + window.scrollY;
  const highest = (height * (1.3 - horizon)) / 2;
  const lowest = (height * (1.68 - horizon)) / 2;
  const skyline = Math.max(highest, textBottom + 30);
  return {
    tall,
    width,
    height,
    textBottom,
    skyline,
    late: Math.max(0, skyline - lowest),
    shiftY: 1 - (2 * Math.min(skyline, lowest)) / height - horizon,
  };
};

/* Until the live map is ready, the poster is lined up in the same way. */
const placePoster = () => {
  if (stage.classList.contains("is-live")) return;
  const { tall, width, height, skyline, late } = measureHero();
  const image = tall ? POSTERS.tall : POSTERS.wide;
  const scale = Math.max(width / image.width, height / image.height);
  const top = height - (image.height - image.skyline) * scale;
  const shift = Math.max(0, skyline - top - Math.min(late, window.scrollY));
  poster.style.setProperty("--poster-shift", `${shift.toFixed(1)}px`);
};
placePoster();
document.fonts?.ready.then(placePoster);
window.addEventListener("scroll", placePoster, { passive: true });
window.addEventListener("resize", placePoster);

/* Draws the live map until the signal is aborted, which happens when the graphics context is lost. */
const run = async (signal) => {
  const coarse = window.matchMedia("(max-width: 48rem), (pointer: coarse)").matches;
  const terrain = await createTerrain(canvas, { url: canvas.dataset.terrain, coarse, theme: theme() });
  if (signal.aborted) return;

  const labels = [...labelLayer.children].map((node) => {
    const [lat, lon] = node.dataset.at.split(",").map(Number);
    const base = terrain.locate(lat, lon, 0.03);
    /* Names of lakes stand below the shore: the lowest point of a circle (km) around the lake. */
    const radius = Number(node.dataset.shore || 0);
    const shore = Array.from({ length: radius ? 16 : 0 }, (_, i) => {
      const angle = (i / 16) * 2 * Math.PI;
      return [base[0] + Math.cos(angle) * radius, base[1], base[2] + Math.sin(angle) * radius];
    });
    return { node, base, shore };
  });

  /* Scroll positions at which each shot is fully reached. */
  let anchors = [];
  let shots = WIDE;
  let hero;
  const measure = () => {
    terrain.resize(coarse ? 1.75 : 2);
    hero = measureHero();
    /* Between portrait and widescreen the camera steps back, so the route still fits beside the cards. */
    const back = hero.tall ? 1 : Math.max(1, (1.6 * hero.height) / hero.width);
    shots = (hero.tall ? TALL : WIDE).map((shot, i) =>
      i ? { ...shot, dist: shot.dist * back } : { ...shot, shiftY: hero.shiftY },
    );
    /* Beside the map a card is read in the middle; on tall screens it sits below the route. */
    const line = window.innerHeight * (hero.tall ? 0.76 : 0.5);
    anchors = [{ at: 0, shot: 0 }];
    stage.querySelectorAll("[data-shot]").forEach((node) => {
      const rect = node.getBoundingClientRect();
      const centre = rect.top + window.scrollY + rect.height / 2 - line;
      anchors.push({ at: Math.max(1, centre), shot: Number(node.dataset.shot) });
    });
  };

  const shotAt = (y) => {
    let i = 0;
    while (i < anchors.length - 2 && y > anchors[i + 1].at) i += 1;
    const a = anchors[i];
    const b = anchors[i + 1];
    /* Each camera holds for a moment while its card is in the middle. */
    const t = clamp01(((y - a.at) / (b.at - a.at) - 0.12) / 0.76);
    return still.matches ? (t > 0.5 ? b.shot : a.shot) : mix(a.shot, b.shot, smooth(t));
  };

  measure();
  let shot = shotAt(window.scrollY);
  let intro = still.matches || shot > 0.02 ? 1 : 0;
  let sway = 0;
  let swayGoal = 0;
  let walked = 0;
  let scrolled = 0;
  let started = 0;
  let last = 0;
  let frame = 0;
  let onScreen = true;

  const draw = (now) => {
    window.cancelAnimationFrame(frame);
    frame = 0;
    if (!started) started = now;
    /* Easing depends on elapsed time, so it feels the same at 30 and at 120 fps. */
    const elapsed = Math.max(0, Math.min(0.25, (now - (last || now - 16)) / 1000));
    last = now;
    const goal = shotAt(window.scrollY);
    shot = still.matches ? goal : mix(shot, goal, 1 - Math.exp(-elapsed * 9));
    if (Math.abs(shot - goal) < 0.0004) shot = goal;
    sway = mix(sway, swayGoal, 1 - Math.exp(-elapsed * 4));
    if (intro < 1) intro = clamp01((now - started - 250) / 2600);
    const opening = 1 - (1 - intro) ** 3;

    const i = Math.min(2, Math.floor(shot));
    const t = shot - i;
    const camera = {};
    Object.keys(shots[0]).forEach((key) => {
      camera[key] = mix(shots[i][key], shots[i + 1][key], t);
    });
    camera.azimuth += sway - (1 - opening) * 9;
    camera.dist *= 1 + (1 - opening) * 0.1;
    camera.shiftY -= (1 - clamp01(shot)) * ((2 * Math.max(0, hero.late - window.scrollY)) / hero.height);
    terrain.setCamera(camera);

    /* Hero: route drawn once. Step 1: only the direct line. Step 2: the route returns. */
    const away = clamp01((shot - 0.35) / 0.4);
    const back = clamp01((shot - 1.15) / 0.75);
    const route = shot < 1 ? opening * (1 - away) : back;
    const direct = clamp01((shot - 0.55) / 0.42);
    /* Step 3: people walk the route. They come to rest a few seconds after the last scroll. */
    const crowd = clamp01((shot - 2.35) / 0.5);
    const pace = still.matches || !crowd ? 0 : smooth(clamp01((4800 - (now - scrolled)) / 1800));
    walked += (elapsed * pace) / 80;
    const walkers = crowd ? Array.from({ length: 16 }, (_, k) => (k / 16 + walked) % 1) : [];
    terrain.render({ route, direct, walkers, walkerAlpha: crowd });

    labels.forEach(({ node, base, shore }) => {
      const water = shore.length > 0;
      const p = terrain.project(base);
      if (water) p.y = Math.max(...shore.map((point) => terrain.project(point).y));
      const top = Math.max(76, hero.textBottom - window.scrollY) + (water ? 0 : 52);
      const bottom = hero.height - (water ? 32 : 6);
      const inside = p.front && p.x > 30 && p.x < hero.width - 30 && p.y > top && p.y < bottom;
      const on = inside && opening > 0.55 && terrain.isVisible(base);
      node.classList.toggle("is-on", on);
      node.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, ${water ? "0.2rem" : "-100%"})`;
    });

    const moving = intro < 1 || shot !== goal || Math.abs(sway - swayGoal) > 0.01 || pace > 0;
    if (moving && !still.matches) request();
    else last = 0;
  };
  const request = () => {
    if (!frame && onScreen) frame = window.requestAnimationFrame(draw);
  };
  /* A new size clears the canvas, so it is redrawn before the browser paints. */
  const refresh = () => {
    measure();
    if (onScreen) draw(performance.now());
  };

  labelLayer.hidden = false;
  stage.classList.add("is-live");
  refresh();

  window.addEventListener(
    "scroll",
    () => {
      scrolled = performance.now();
      request();
    },
    { passive: true, signal },
  );
  const resizing = new ResizeObserver(refresh);
  resizing.observe(stage);
  resizing.observe(view);
  const watching = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    request();
  });
  watching.observe(stage);

  /* Moving the window to a screen with another pixel density keeps its size in CSS pixels. */
  const watchDensity = () =>
    window
      .matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
      .addEventListener("change", () => (refresh(), watchDensity()), { once: true, signal });
  watchDensity();

  if (window.matchMedia("(hover: hover)").matches) {
    stage.addEventListener(
      "pointermove",
      (event) => {
        swayGoal = still.matches ? 0 : (event.clientX / window.innerWidth - 0.5) * 5;
        request();
      },
      { signal },
    );
  }

  const applyTheme = () => {
    terrain.setTheme(theme());
    request();
  };
  document.addEventListener("themechange", applyTheme, { signal });
  prefersDark.addEventListener("change", applyTheme, { signal });
  signal.addEventListener("abort", () => {
    window.cancelAnimationFrame(frame);
    resizing.disconnect();
    watching.disconnect();
  });
};

/* Without WebGL2, or while the graphics context is lost, the poster of the same view is shown. */
const showPoster = () => {
  stage.classList.remove("is-live");
  labelLayer.hidden = true;
  placePoster();
};
let live;
const start = () => {
  live = new AbortController();
  run(live.signal).catch((error) => {
    live.abort();
    showPoster();
    console.info("Relief map unavailable, showing the still image instead.", error);
  });
};
canvas.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  live.abort();
  showPoster();
});
canvas.addEventListener("webglcontextrestored", start);
start();
