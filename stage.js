/* Connects the relief map (terrain.js) with the page: camera, labels, route and theme. */

import { createTerrain } from "./terrain.js";

const stage = document.querySelector("[data-stage]");
const view = stage.querySelector("[data-stage-view]");
const canvas = stage.querySelector("canvas");
const heroText = stage.querySelector(".hero-grid");
const labelLayer = stage.querySelector("[data-labels]");
const still = window.matchMedia("(prefers-reduced-motion: reduce)");
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");

const theme = () =>
  document.documentElement.dataset.theme || (prefersDark.matches ? "dark" : "light");

/* One camera per shot: 0 = hero, 1 to 3 = the steps of the approach. */
const WIDE = [
  { x: -1.4, z: 1.6, y: 0.8, dist: 40, azimuth: 200, pitch: 25, fov: 32, shiftX: 0, shiftY: -0.36 },
  { x: -4.6, z: 0.6, y: 1.2, dist: 25, azimuth: 228, pitch: 25, fov: 32, shiftX: 0.34, shiftY: -0.06 },
  { x: -4.6, z: 0.6, y: 1.2, dist: 24, azimuth: 286, pitch: 34, fov: 32, shiftX: 0.34, shiftY: -0.04 },
  { x: -4.6, z: 0.6, y: 1.0, dist: 27, azimuth: 360, pitch: 76, fov: 32, shiftX: 0.34, shiftY: 0 },
];
const TALL = [
  { x: -5.4, z: 1.2, y: 0.8, dist: 56, azimuth: 204, pitch: 27, fov: 38, shiftX: 0, shiftY: -0.5 },
  { x: -4.8, z: 0.4, y: 1.2, dist: 47, azimuth: 228, pitch: 31, fov: 38, shiftX: 0, shiftY: 0.4 },
  { x: -4.8, z: 0.4, y: 1.2, dist: 40, azimuth: 286, pitch: 42, fov: 38, shiftX: 0, shiftY: 0.4 },
  { x: -4.8, z: 0.4, y: 1.0, dist: 54, azimuth: 360, pitch: 78, fov: 38, shiftX: 0, shiftY: 0.4 },
];

const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (t) => t * t * (3 - 2 * t);

const run = async () => {
  const coarse = window.matchMedia("(max-width: 48rem)").matches;
  const terrain = await createTerrain(canvas, { url: canvas.dataset.terrain, coarse, theme: theme() });

  const labels = [...labelLayer.children].map((node) => {
    const [lat, lon] = node.dataset.at.split(",").map(Number);
    return { node, base: terrain.locate(lat, lon, 0.03), water: node.classList.contains("label-water") };
  });

  /* Scroll positions at which each shot is fully reached. */
  let anchors = [];
  let shots = WIDE;
  let heroBottom = 0;
  const measure = () => {
    terrain.resize(coarse ? 1.75 : 2);
    const tall = view.clientWidth < view.clientHeight * 0.95;
    /* The hero skyline starts right below the text, whatever its height. */
    heroBottom = heroText.getBoundingClientRect().bottom + window.scrollY;
    const skyline = 1 - (2 * (heroBottom + 30)) / view.clientHeight;
    const shiftY = Math.max(-0.68, Math.min(-0.3, skyline - (tall ? 0.34 : 0.59)));
    shots = (tall ? TALL : WIDE).map((shot, i) => (i ? shot : { ...shot, shiftY }));
    /* Beside the map a card is read in the middle; on tall screens it sits below the route. */
    const line = window.innerHeight * (tall ? 0.76 : 0.5);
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
  let started = 0;
  let last = 0;
  let frame = 0;
  let onScreen = true;

  const draw = (now) => {
    frame = 0;
    if (!started) started = now;
    /* Easing depends on elapsed time, so it feels the same at 30 and at 120 fps. */
    const elapsed = Math.min(0.25, (now - (last || now - 16)) / 1000);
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
    terrain.setCamera(camera);

    /* Hero: route drawn once. Step 1: only the direct line. Step 2: the route returns. */
    const away = clamp01((shot - 0.35) / 0.4);
    const back = clamp01((shot - 1.15) / 0.75);
    const route = shot < 1 ? opening * (1 - away) : back;
    const direct = clamp01((shot - 0.55) / 0.42);
    const crowd = clamp01((shot - 2.35) / 0.5);
    const walkers = crowd
      ? Array.from({ length: 16 }, (_, k) => (k / 16 + (still.matches ? 0 : now / 90000)) % 1)
      : [];
    terrain.render({ route, direct, walkers, walkerAlpha: crowd });

    labels.forEach(({ node, base, water }) => {
      const p = terrain.project(base);
      const top = Math.max(76, heroBottom - window.scrollY) + (water ? 0 : 52);
      const inside =
        p.front && p.x > 30 && p.x < view.clientWidth - 30 && p.y > top && p.y < view.clientHeight - 6;
      const on = inside && opening > 0.55 && terrain.isVisible(base);
      node.classList.toggle("is-on", on);
      node.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, ${water ? "0.7rem" : "-100%"})`;
    });

    const moving = intro < 1 || shot !== goal || Math.abs(sway - swayGoal) > 0.01;
    if (onScreen && !still.matches && (moving || crowd > 0)) request();
    else last = 0;
  };
  const request = () => {
    if (!frame && onScreen) frame = window.requestAnimationFrame(draw);
  };

  labelLayer.hidden = false;
  request();
  stage.classList.add("is-live");

  window.addEventListener("scroll", request, { passive: true });
  new ResizeObserver(() => {
    measure();
    request();
  }).observe(stage);
  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    request();
  }).observe(stage);

  if (window.matchMedia("(hover: hover)").matches && !still.matches) {
    stage.addEventListener("pointermove", (event) => {
      swayGoal = (event.clientX / window.innerWidth - 0.5) * 5;
      request();
    });
  }

  const applyTheme = () => {
    terrain.setTheme(theme());
    request();
  };
  document.addEventListener("themechange", applyTheme);
  prefersDark.addEventListener("change", applyTheme);
  canvas.addEventListener("webglcontextlost", () => stage.classList.remove("is-live"));
};

/* Without WebGL2 the pre-rendered poster of the same view stays in place. */
run().catch((error) => {
  stage.classList.remove("is-live");
  console.info("Relief map unavailable, showing the still image instead.", error);
});
