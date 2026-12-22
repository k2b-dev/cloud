const round = (value) => Math.round(value * 10) / 10;
const point = (x, y) => `${round(x)} ${round(y)}`;
const strokeWidth = (size, pressure) => size * (0.35 + 0.65 * Math.min(1, Math.max(0, pressure)));
const penSize = 4.2;
const centeredBox = (x, y) => `${-x} ${-y} ${2 * x} ${2 * y}`;
const strokeOutline = (points, size) => {
  const first = points[0];
  if (!first) return "";
  if (points.length === 1) {
    const radius = round(strokeWidth(size, first.pressure) / 2);
    const arc = (x) => `A${radius} ${radius} 0 1 0 ${point(x, first.y)}`;
    return `M${point(first.x - radius, first.y)}${arc(first.x + radius)}${arc(first.x - radius)}Z`;
  }
  const left = [];
  const right = [];
  points.forEach((current, index) => {
    const before = points[index - 1] ?? current;
    const after = points[index + 1] ?? current;
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    const length = Math.hypot(dx, dy) || 1;
    const radius = strokeWidth(size, current.pressure) / 2;
    const nx = (-dy / length) * radius;
    const ny = (dx / length) * radius;
    left.push({
      x: current.x + nx,
      y: current.y + ny,
      radius,
    });
    right.push({
      x: current.x - nx,
      y: current.y - ny,
      radius,
    });
  });
  right.reverse();
  // Quadratic segments through the midpoints of neighbouring edge points keep the outline smooth without overshoot.
  const edge = (side) =>
    side
      .map((current, index) => {
        if (index === 0) return "";
        const next = side[index + 1];
        if (!next) return `L${point(current.x, current.y)}`;
        return `Q${point(current.x, current.y)} ${point((current.x + next.x) / 2, (current.y + next.y) / 2)}`;
      })
      .join("");
  const cap = (from, to) => `A${round(from.radius)} ${round(from.radius)} 0 0 0 ${point(to.x, to.y)}`;
  const start = left[0] ?? right[0];
  const end = left[left.length - 1];
  const back = right[0];
  const backEnd = right[right.length - 1];
  if (!start || !end || !back || !backEnd) return "";
  return `M${point(start.x, start.y)}${edge(left)}${cap(end, back)}${edge(right)}${cap(backEnd, start)}Z`;
};

export function installInk(model, handlers, test, hint) {
  const $ = (selector) => document.querySelector(selector);
  const svg = $("#ink");
  let active,
    points = [],
    last = "Noch keine Berührung erkannt.";
  const say = (message) => {
    $("#sigStatus").textContent = message;
  };
  function update() {
    if (!active) {
      if (model.paths.length) svg.setAttribute("viewBox", model.paths.at(-1).box);
      else svg.removeAttribute("viewBox");
    }
    svg.innerHTML =
      model.paths.map(({ d }) => `<path d="${d}"/>`).join("") + (points.length ? `<path d="${strokeOutline(points, penSize)}"/>` : "");
    $(".prompt").hidden = !!(model.paths.length || points.length);
    for (const name of ["undo", "erase", "submit"]) $(`[data-cmd=${name}]`).disabled = !model.paths.length || !!points.length;
    say(
      test
        ? last + (model.paths.length ? ` · ${model.paths.length} ${model.paths.length === 1 ? "Strich" : "Striche"}` : "")
        : model.paths.length
          ? "Zeichnung vorhanden"
          : "Kein Strich",
    );
  }
  handlers.undo = () => {
    model.paths.pop();
    last = "Letzter Strich entfernt.";
    update();
  };
  handlers.erase = () => {
    model.paths = [];
    last = "Zeichnung gelöscht.";
    update();
  };
  function sample(e) {
    const { left, top, right, bottom } = active.bounds;
    if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) return;
    const m = svg.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    if (!Number.isFinite(p.x + p.y) || (points.length && Math.hypot(p.x - points.at(-1).x, p.y - points.at(-1).y) < 1.2)) return;
    // A narrower or wider pad exposes space beyond the original viewBox. Grow around
    // the same centre only on release, so the pen never moves away from the pointer.
    active.halfWidth = Math.max(active.halfWidth, Math.abs(p.x) + penSize);
    active.halfHeight = Math.max(active.halfHeight, Math.abs(p.y) + penSize);
    points.push({ x: p.x, y: p.y, pressure: e.pointerType === "pen" && e.pressure > 0 ? e.pressure : 0.65 });
  }
  const stop = () => {
    if (!active) return;
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", finishStroke, true);
    window.removeEventListener("pointercancel", cancelStroke, true);
    window.removeEventListener("blur", cancelStroke);
    active = null;
    points = [];
  };
  const move = (e) => {
    if (e.pointerId !== active.id) return;
    if (e.cancelable) e.preventDefault();
    const events = e.getCoalescedEvents?.() || [];
    for (const p of events) sample(p);
    sample(e);
    update();
  };
  const finishStroke = (e) => {
    if (e.pointerId !== active.id) return;
    sample(e);
    if (points.length > 1) {
      model.paths.push({ d: strokeOutline(points, penSize), box: centeredBox(active.halfWidth, active.halfHeight) });
      last = active.name + " · Strich übernommen";
    } else last = active.name + " · Nur aufgetippt. Bitte eine Linie ziehen.";
    stop();
    update();
  };
  const cancelStroke = (e) => {
    if (e.type !== "blur" && e.pointerId !== active?.id) return;
    last = "Zeichnen unterbrochen. Bitte setzen Sie noch einmal an.";
    stop();
    update();
    if (!test) $("#formError").innerHTML = hint(last);
  };
  svg.addEventListener(
    "touchstart",
    (e) => {
      if (e.cancelable) e.preventDefault();
    },
    { passive: false },
  );
  svg.addEventListener("contextmenu", (e) => e.preventDefault());
  svg.onpointerdown = (e) => {
    if (e.button !== 0 && !(e.pointerType !== "mouse" && e.button === -1)) return;
    if (active?.kind === "touch" && e.pointerType === "pen") stop();
    if (active) return;
    if (e.cancelable) e.preventDefault();
    $("#formError").replaceChildren();
    const bounds = svg.getBoundingClientRect();
    if (!model.paths.length) svg.setAttribute("viewBox", centeredBox(bounds.width / 2, bounds.height / 2));
    const { width, height } = svg.viewBox.baseVal;
    const name = { touch: "Finger", pen: "Stift", mouse: "Maus" }[e.pointerType] || "Kontakt";
    active = { id: e.pointerId, name, kind: e.pointerType, bounds, halfWidth: width / 2, halfHeight: height / 2 };
    last = name + " erkannt";
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", finishStroke, true);
    window.addEventListener("pointercancel", cancelStroke, true);
    window.addEventListener("blur", cancelStroke);
    try {
      svg.setPointerCapture(e.pointerId);
    } catch {}
    sample(e);
    update();
  };
  handlers.endStroke = stop;
  update();
}
