import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import petUrl from "./assets/pet.png";

const PET_SIZE = 180;
const DRAG_THRESHOLD = 4;

function Pet() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragState = useRef<{
    startX: number;
    startY: number;
    dragging: boolean;
  } | null>(null);

  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = PET_SIZE;
      canvas.height = PET_SIZE;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(image, 0, 0, PET_SIZE, PET_SIZE);
      const imageData = ctx.getImageData(0, 0, PET_SIZE, PET_SIZE);
      const alpha = computeAlphaMask(imageData);
      for (let i = 0; i < alpha.length; i += 1) {
        imageData.data[i * 4 + 3] = alpha[i];
      }
      ctx.putImageData(imageData, 0, 0);
      void invoke("set_pet_hit_region", {
        width: PET_SIZE,
        height: PET_SIZE,
        alphaMask: alpha,
      });
    };
    image.src = petUrl;
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    dragState.current = {
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const state = dragState.current;
    if (!state || state.dragging) return;
    const distance = Math.hypot(
      event.clientX - state.startX,
      event.clientY - state.startY,
    );
    if (distance >= DRAG_THRESHOLD) {
      state.dragging = true;
      void getCurrentWebviewWindow()
        .startDragging()
        .catch(() => {
          if (dragState.current) dragState.current.dragging = false;
        });
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const state = dragState.current;
    dragState.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!state || !state.dragging) {
      void invoke("toggle_main_window");
    }
  };

  return (
    <div className="pet-root">
      <canvas
        ref={canvasRef}
        className="pet-canvas"
        width={PET_SIZE}
        height={PET_SIZE}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          dragState.current = null;
        }}
      />
    </div>
  );
}

function computeAlphaMask(imageData: ImageData): Uint8Array {
  const { width, height, data } = imageData;
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i += 1) {
    alpha[i] = data[i * 4 + 3];
  }

  const hasTransparentBorder = Array.from({ length: width * 2 + height * 2 }, (_, i) => {
    if (i < width) return alpha[i] <= 8;
    if (i < width * 2) return alpha[(height - 1) * width + (i - width)] <= 8;
    const x = i - width * 2;
    if (x < height) return alpha[x * width] <= 8;
    return alpha[x * width + width - 1] <= 8;
  }).some(Boolean);

  if (hasTransparentBorder) return alpha;

  const seedR = data[0];
  const seedG = data[1];
  const seedB = data[2];
  const threshold = 16 * 16 * 3;
  const visited = new Uint8Array(width * height);
  const queue: number[] = [];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        queue.push(y * width + x);
      }
    }
  }

  while (queue.length > 0) {
    const index = queue.pop()!;
    if (visited[index]) continue;
    visited[index] = 1;
    const r = data[index * 4];
    const g = data[index * 4 + 1];
    const b = data[index * 4 + 2];
    const dr = r - seedR;
    const dg = g - seedG;
    const db = b - seedB;
    if (dr * dr + dg * dg + db * db > threshold) continue;
    alpha[index] = 0;
    const x = index % width;
    const y = Math.floor(index / width);
    if (x > 0) queue.push(index - 1);
    if (x < width - 1) queue.push(index + 1);
    if (y > 0) queue.push(index - width);
    if (y < height - 1) queue.push(index + width);
  }

  return alpha;
}

createRoot(document.getElementById("root")!).render(<Pet />);
