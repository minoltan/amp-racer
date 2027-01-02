"use client";

import { useState, type RefObject } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import { WHEEL_RADIUS, carParts } from "@/lib/car-shapes";
import { DESIGNER_CARS, MODELS, PAINTS, chooseCar, isDesignerCar, type CarChoice } from "@/lib/garage";
import { PanelDialog, optionStyle, titleStyle } from "./auth-ui";

// What the paint and glass reflect, rendered once per canvas for day and for night.
const reflections = new WeakMap<THREE.WebGLRenderer, Map<boolean, THREE.Texture>>();

type Reflector = (
  color: string, strength: number, size: [number, number, number], at: [number, number, number],
) => void;

// A night street, with lit windows along both sides, street lamps overhead and some neon
function nightStreet(lit: Reflector) {
  lit("#05060c", 1, [60, 0.1, 60], [0, -1, 0]); // the road
  lit("#2a3470", 1, [60, 3, 0.1], [0, 1, 14]); // a glow along the horizon
  lit("#2a3470", 1, [60, 3, 0.1], [0, 1, -14]);
  for (let i = -4; i <= 4; i++) {
    for (const side of [-1, 1]) {
      lit(i % 3 ? "#ffc98a" : "#8fb8ff", 2.2, [1.4, 1 + ((i + 5) % 3), 0.1], [i * 3.1, 3.4, side * 12]);
    }
    if (i % 2 === 0) lit("#ffe2b8", 9, [0.5, 0.1, 1.6], [i * 3.5, 8, 4]);
    if (i % 2 === 0) lit("#cfe0ff", 7, [2.4, 0.1, 0.5], [i * 3.5, 9, -3]);
  }
  lit("#ff2f7d", 3, [0.1, 1.2, 5], [16, 2.5, -4]);
  lit("#12d8ff", 3, [0.1, 1, 6], [-16, 2, 3]);
}

// A street under a blue sky: buildings either side, a bright horizon and the sun
function dayStreet(lit: Reflector) {
  lit("#55575c", 1, [80, 0.1, 80], [0, -1, 0]);
  for (const side of [-1, 1]) {
    lit("#dfeaf5", 1, [0.1, 8, 60], [side * 30, 3, 0]);
    for (let i = -4; i <= 4; i++) {
      const height = 5 + ((i * 7 + 40) % 5) * 1.6;
      lit(i % 2 ? "#8d7566" : "#a4a19a", 0.8, [4.6, height, 0.1], [i * 5, height / 2 - 1, side * 14]);
    }
  }
  for (const [x, z] of [[-9, 5], [4, -7], [13, 8]]) lit("#ffffff", 1.4, [9, 0.1, 4], [x, 16, z]);
  lit("#fff0cc", 40, [2.4, 0.1, 2.4], [-9, 19, 10]);
}

function reflectionsFor(gl: THREE.WebGLRenderer, daytime: boolean) {
  const all = reflections.get(gl) ?? new Map<boolean, THREE.Texture>();
  reflections.set(gl, all);
  const made = all.get(daytime);
  if (made) return made;
  const street = new THREE.Scene();
  street.background = new THREE.Color(daytime ? "#5c9bd8" : "#0b1030");
  (daytime ? dayStreet : nightStreet)((color, strength, size, at) => {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(...size),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength) }),
    );
    mesh.position.set(...at);
    street.add(mesh);
  });
  const generator = new THREE.PMREMGenerator(gl);
  const { texture } = generator.fromScene(street, 0.02);
  generator.dispose();
  street.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    part.geometry.dispose();
    part.material.dispose();
  });
  all.set(daytime, texture);
  return texture;
}

let numberPlate: THREE.Texture | undefined;
function plateTexture() {
  if (numberPlate) return numberPlate;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#e9e4d2";
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = ctx.fillStyle = "#14234f";
  ctx.lineWidth = 6;
  ctx.strokeRect(7, 7, 242, 114);
  ctx.textAlign = "center";
  ctx.font = "600 20px system-ui, sans-serif";
  ctx.fillText("NEW YORK", 128, 34);
  ctx.font = "700 58px ui-monospace, Consolas, monospace";
  ctx.fillText("AMP 01", 128, 94);
  numberPlate = new THREE.CanvasTexture(canvas);
  numberPlate.colorSpace = THREE.SRGBColorSpace;
  return numberPlate;
}

const CALIPERS: Record<CarChoice["model"], string> = {
  vesper: "#c8102e", falcata: "#e8c400", broadway: "#30343c",
};

type CarRefs = {
  carRef: RefObject<THREE.Group | null>;
  tailRef: RefObject<THREE.MeshBasicMaterial | null>;
  flameRef: RefObject<THREE.Group | null>;
  underglowRef: RefObject<THREE.MeshBasicMaterial | null>;
};

/** A car, facing +X. The game loop moves the named parts and the refs. */
export function Car({ choice, daytime, rival, carRef, tailRef, flameRef, underglowRef, spot }: CarRefs & {
  choice: CarChoice;
  daytime: boolean;
  rival?: boolean; // someone else's, which is drawn more simply
  spot: THREE.Texture; // a soft round blob
}) {
  const envMap = reflectionsFor(useThree((state) => state.gl), daytime);
  const [aim] = useState(() => new THREE.Object3D());
  const { body, cabin, details, wheel, wheels, front, rear } = carParts(choice.model);
  const { color, accent } = PAINTS.find((p) => p.id === choice.paint) ?? PAINTS[0];
  const paint = (attach?: string) => (
    <meshPhysicalMaterial
      attach={attach} color={color} emissive={color} emissiveIntensity={daytime ? 0 : 0.1} metalness={0.2}
      roughness={0.42} clearcoat={1} clearcoatRoughness={0.04} envMap={envMap}
      envMapIntensity={daytime ? 0.9 : 1.9}
    />
  );
  const black = (attach?: string) => (
    <meshStandardMaterial attach={attach} color="#0a0b0f" roughness={0.55} envMap={envMap} envMapIntensity={0.5} />
  );

  return (
    <group ref={carRef} name={rival ? "rival-car" : "car"}>
      <primitive object={aim} position={[22, 0, 0]} />
      {!rival && (
        <spotLight
          position={[front + 0.05, 0.7, 0]} target={aim} color="#fff0cf"
          intensity={daytime ? 0 : 1100} distance={75} angle={0.5} penumbra={0.8} decay={1.5}
        />
      )}
      {/* Shadow, then underglow */}
      <mesh position={[0, 0.02, 0]} rotation-x={-Math.PI / 2} scale={[6.4, 3.1, 1]}>
        <planeGeometry />
        <meshBasicMaterial map={spot} alphaMap={spot} color="#000000" transparent depthWrite={false} />
      </mesh>
      <mesh position={[0, 0.04, 0]} rotation-x={-Math.PI / 2} scale={[7.5, 4.6, 1]}>
        <planeGeometry />
        <meshBasicMaterial
          ref={underglowRef} map={spot} color="#12d8ff" transparent opacity={daytime ? 0.12 : 0.75}
          blending={THREE.AdditiveBlending} depthWrite={false}
        />
      </mesh>

      <group name="body">
        <mesh geometry={body} castShadow>{paint()}</mesh>
        {/* The inside of the shell, seen through the wheel arches */}
        <mesh geometry={body}>
          <meshBasicMaterial color="#040508" side={THREE.BackSide} />
        </mesh>
        {/* In the order of CABIN */}
        <mesh geometry={cabin} castShadow>
          {paint("material-0")}
          <meshPhysicalMaterial
            attach="material-1" color="#05070c" roughness={0.04} metalness={0} clearcoat={1}
            clearcoatRoughness={0.02} envMap={envMap} envMapIntensity={1.3}
          />
          {black("material-2")}
        </mesh>
        <mesh geometry={details.paint}>{paint()}</mesh>
        <mesh geometry={details.dark}>{black()}</mesh>
        <mesh geometry={details.metal}>
          <meshStandardMaterial
            color="#c9ced8" metalness={1} roughness={0.16} envMap={envMap} envMapIntensity={1.2}
            side={THREE.DoubleSide}
          />
        </mesh>
        <mesh geometry={details.head}>
          <meshBasicMaterial color={daytime ? [1.1, 1.1, 1.05] : [2.9, 2.7, 2.3]} />
        </mesh>
        <mesh geometry={details.tail}>
          <meshBasicMaterial ref={tailRef} color="#ff1a2a" />
        </mesh>
        <mesh position={[rear - 0.022, choice.model === "broadway" ? 0.71 : 0.56, 0]} rotation-y={-Math.PI / 2}>
          <planeGeometry args={[0.3, 0.15]} />
          <meshStandardMaterial map={plateTexture()} roughness={0.5} />
        </mesh>
        {/* Boost flames */}
        <group ref={flameRef} position={[rear, 0.36, 0]} visible={false}>
          {[-0.5, 0.5].map((z) => (
            <mesh key={z} position={[-0.65, 0, z]} rotation-z={Math.PI / 2}>
              <coneGeometry args={[0.09, 1.3, 16, 1, true]} />
              <meshBasicMaterial
                color={[0.75, 1.9, 2.6]} transparent opacity={0.8} blending={THREE.AdditiveBlending}
                depthWrite={false}
              />
            </mesh>
          ))}
        </group>
      </group>

      {wheels.map((w) => (
        <group
          key={`${w.front} ${w.right}`} name={w.front ? "steer" : "wheel"}
          position={[w.x, WHEEL_RADIUS, w.z]}
        >
          {/* The first child spins. The other is the brake caliper, which doesn't. */}
          <group>
            <group rotation-y={w.right ? 0 : Math.PI}>
              <mesh geometry={wheel.tyre}>
                <meshStandardMaterial color="#111216" roughness={0.88} side={THREE.DoubleSide} />
              </mesh>
              <mesh geometry={wheel.rim}>
                <meshStandardMaterial
                  color={accent ?? (choice.model === "falcata" ? "#3a3d45" : "#b9bec9")} metalness={0.95}
                  roughness={0.26}
                  envMap={envMap} envMapIntensity={1.3} side={THREE.DoubleSide}
                />
              </mesh>
              <mesh geometry={wheel.disc}>
                <meshStandardMaterial color="#6b6f78" metalness={0.9} roughness={0.42} envMap={envMap} />
              </mesh>
            </group>
          </group>
          <mesh geometry={wheel.caliper} rotation-y={w.right ? 0 : Math.PI}>
            <meshStandardMaterial color={accent ?? CALIPERS[choice.model]} roughness={0.4} envMap={envMap} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

/** Picks the car. The game pauses and circles it meanwhile, so every choice shows at once. */
export function GarageDialog({ choice, onClose }: { choice: CarChoice; onClose: () => void }) {
  const chosen = PAINTS.find((p) => p.id === choice.paint) ?? PAINTS[0];
  return (
    <PanelDialog label="Choose your car" closeLabel="Back to the race" beside onClose={onClose}>
      <h2 className={titleStyle}>Choose your car</h2>
      <fieldset className="mb-5">
        <legend className="mb-2 text-[#a3b3d6]">Model</legend>
        <div className="flex flex-col gap-2">
          {MODELS.map((model) => (
            <label key={model.id} className={`${optionStyle} block px-3 py-2`}>
              <input
                type="radio" name="model" className="sr-only"
                checked={choice.model === model.id} onChange={() => chooseCar({ model: model.id })}
              />
              <span className="block font-bold">{model.name}</span>
              <span className="block text-xs text-[#a3b3d6]">{model.kind}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="mb-5">
        <legend className="mb-2 text-[#a3b3d6]">
          Paint: <span className="text-[#e3eaff]">{isDesignerCar(chosen) ? "designer livery" : chosen.name}</span>
        </legend>
        <div className="flex gap-2">
          {PAINTS.filter((paint) => !isDesignerCar(paint)).map((paint) => (
            <label key={paint.id} title={paint.name} className={`${optionStyle} p-1 has-checked:border-2`}>
              <input
                type="radio" name="paint" aria-label={paint.name} className="sr-only"
                checked={choice.paint === paint.id} onChange={() => chooseCar({ paint: paint.id })}
              />
              <span className="block size-6" style={{ background: paint.color }} />
            </label>
          ))}
        </div>
      </fieldset>
      {DESIGNER_CARS.length > 0 && (
        <fieldset>
          <legend className="mb-2 text-[#a3b3d6]">Designer cars</legend>
          <div className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-1">
            {DESIGNER_CARS.map((car) => (
              <label key={car.id} className={`${optionStyle} flex items-start gap-3 px-3 py-2`}>
                <input
                  type="radio" name="paint" className="sr-only"
                  checked={choice.paint === car.id} onChange={() => chooseCar({ paint: car.id })}
                />
                <span
                  aria-hidden className="mt-0.5 block size-6 shrink-0"
                  style={{ background: `linear-gradient(135deg, ${car.color} 60%, ${car.accent} 60%)` }}
                />
                <span>
                  <span className="block font-bold">{car.name}</span>
                  {car.backstory && <span className="block text-xs text-[#a3b3d6]">{car.backstory}</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <p className="mt-5 text-xs text-[#a3b3d6]">Every car drives the same, so lap times stay fair.</p>
    </PanelDialog>
  );
}
