type Point = [x: number, y: number];

/** Draws the console's metal once, as a tile that repeats. It is made from a number, so it looks the same each time. */
export function metalTile(seed = 7, size = 900): string {
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const between = (low: number, high: number) => low + random() * (high - low);
  const canvas = document.createElement("canvas");
  const sharpness = 1.5;
  canvas.width = canvas.height = size * sharpness;
  const pen = canvas.getContext("2d")!;
  pen.scale(sharpness, sharpness);
  pen.fillStyle = "#cc6c1c";
  pen.fillRect(0, 0, size, size);

  const line = (points: Point[], shift: number, colour: string, width: number) => {
    pen.strokeStyle = colour;
    pen.lineWidth = width;
    pen.beginPath();
    points.forEach(([x, y]) => pen.lineTo(x + shift, y + shift));
    pen.stroke();
  };
  /** A dark line with light on its lower edge. */
  const groove = (points: Point[]) => {
    line(points, 0, "rgba(70,24,2,.62)", 1.4);
    line(points, 1.1, "rgba(255,196,120,.34)", 1);
  };
  const outline = (x: number, y: number, w: number, h: number, cut = 0): Point[] => [
    [x + cut, y], [x + w - cut, y], [x + w, y + cut], [x + w, y + h - cut], [x + w - cut, y + h], [x + cut, y + h], [x, y + h - cut], [x, y + cut], [x + cut, y],
  ];
  const slot = (x: number, y: number, w: number, h: number, colour: string) => {
    pen.fillStyle = colour;
    pen.fillRect(x, y, w, h);
    groove(outline(x, y, w, h));
  };
  const circle = (x: number, y: number, radius: number) => {
    pen.beginPath();
    pen.arc(x, y, radius, 0, 7);
  };

  /** Puts something on a plate: vents, a dial, a hatch, pipes or a hole. */
  function dress(x: number, y: number, w: number, h: number): void {
    const edge = 7;
    if (w < 34 || h < 26) return;
    const kind = random();
    if (kind < 0.17) {
      for (let i = 0; i < Math.floor((h - 2 * edge) / 7); i++) slot(x + edge, y + edge + i * 7, w - 2 * edge, 3, "rgba(60,20,2,.5)");
    } else if (kind < 0.3) {
      const [radius, middleX, middleY] = [Math.min(w, h) / 2 - edge, x + w / 2, y + h / 2];
      for (const part of [1, 0.68, 0.3]) {
        for (const [shift, colour] of [[0, "rgba(70,24,2,.55)"], [1, "rgba(255,196,120,.3)"]] as const) {
          pen.strokeStyle = colour;
          pen.lineWidth = 1.2;
          circle(middleX + shift, middleY + shift, radius * part);
          pen.stroke();
        }
      }
      groove([[middleX, middleY], [middleX + radius * 0.9, middleY - radius * 0.35]]);
    } else if (kind < 0.52) {
      groove(outline(x + edge, y + edge, w - 2 * edge, h - 2 * edge, Math.min(w, h) * 0.2));
      if (random() < 0.5) slot(x + edge * 2.2, y + h / 2 - 2, w * 0.36, 4, "rgba(50,16,2,.6)");
    } else if (kind < 0.78) {
      for (let i = 0, count = 2 + random() * 3; i < count; i++) {
        const [startX, startY] = [between(x + edge, x + w * 0.5), between(y + edge, y + h - edge)];
        const endY = Math.max(y + 4, Math.min(y + h - 4, startY + between(-16, 16)));
        groove([[x + 3, startY], [startX, startY], [startX + Math.abs(endY - startY), endY], [x + w - 4, endY]]);
      }
    } else if (kind < 0.86) {
      slot(x + w * 0.3, y + h * 0.3, w * 0.4, h * 0.4, "rgba(36,14,4,.78)");
    }
    if (random() >= 0.5) return;
    for (const [rivetX, rivetY] of [[x + 5, y + 5], [x + w - 5, y + h - 5]] as const) {
      pen.fillStyle = "rgba(70,24,2,.7)";
      circle(rivetX, rivetY, 1.9);
      pen.fill();
      pen.fillStyle = "rgba(255,205,140,.55)";
      circle(rivetX - 0.6, rivetY - 0.6, 0.8);
      pen.fill();
    }
  }

  /** Cuts the sheet into plates, again and again. */
  (function cut(x: number, y: number, w: number, h: number, depth: number): void {
    if (depth > 0 && Math.max(w, h) > 74 && (depth > 3 || random() < 0.86)) {
      const part = between(0.3, 0.7);
      if (w > h) {
        cut(x, y, w * part, h, depth - 1);
        cut(x + w * part, y, w * (1 - part), h, depth - 1);
      } else {
        cut(x, y, w, h * part, depth - 1);
        cut(x, y + h * part, w, h * (1 - part), depth - 1);
      }
      return;
    }
    const shade = random();
    pen.fillStyle = shade < 0.5 ? `rgba(110,38,4,${0.05 + shade * 0.42})` : `rgba(255,178,84,${(shade - 0.5) * 0.5})`;
    pen.fillRect(x, y, w, h);
    groove(outline(x, y, w, h));
    dress(x, y, w, h);
  })(0, 0, size, size, 8);

  // Stains from heat. Each is drawn past the edges as well, so that the tile repeats without a seam.
  for (let i = 0; i < 26; i++) {
    const [x, y, radius, isDark] = [random() * size, random() * size, between(70, 230), random() < 0.58];
    for (const shiftX of [-size, 0, size]) {
      for (const shiftY of [-size, 0, size]) {
        const stain = pen.createRadialGradient(x + shiftX, y + shiftY, 0, x + shiftX, y + shiftY, radius);
        stain.addColorStop(0, isDark ? "rgba(96,28,2,.2)" : "rgba(255,186,92,.17)");
        stain.addColorStop(1, "rgba(0,0,0,0)");
        pen.fillStyle = stain;
        pen.fillRect(0, 0, size, size);
      }
    }
  }
  return canvas.toDataURL("image/jpeg", 0.84);
}
