/**
 * generate_demos.js
 * Creates 3 demo .schem files using the prismarine-schematic API.
 *
 * Run: node generate_demos.js
 */

const { Schematic } = require('./node_modules/prismarine-schematic/index.js');
const { Vec3 } = require('vec3');
const fs = require('fs');
const path = require('path');

const VERSION = '1.16.4'; // match prismarine-schematic's tested version
const OUT_DIR = path.join(__dirname, 'schematics');

// Helper: read a real .schem to get a Block factory, then build a fresh Schematic
async function makeSchematic(sizeX, sizeY, sizeZ) {
  // Bootstrap from the existing smallhouse file to get a Block constructor
  const template = await Schematic.read(fs.readFileSync(path.join(OUT_DIR, 'smallhouse1.schem')));
  const BlockFactory = template.Block;

  const schem = new Schematic(VERSION, new Vec3(sizeX, sizeY, sizeZ), new Vec3(0, 0, 0));
  schem.Block = BlockFactory;
  schem.palette = [0]; // 0 = air stateId always
  schem.blocks = new Array(sizeX * sizeY * sizeZ).fill(0);
  return schem;
}

function getBlockStateId(schem, name) {
  const block = schem.Block.fromName(name, 0);
  const sid = block.stateId;
  if (!schem.palette.includes(sid)) schem.palette.push(sid);
  return sid;
}

function setBlock(schem, x, y, z, stateId) {
  const { x: sx, y: sy, z: sz } = schem.size;
  if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return;
  const idx = (y * sz + z) * sx + x;
  const palIdx = schem.palette.indexOf(stateId);
  schem.blocks[idx] = palIdx >= 0 ? palIdx : 0;
}

// ─────────────────────────────────────────────────────────
// 1. Golden Pyramid  (15×8×15)
// ─────────────────────────────────────────────────────────
async function createGoldenPyramid() {
  const size = 15;
  const height = Math.ceil(size / 2);
  const schem = await makeSchematic(size, height, size);

  const gold    = getBlockStateId(schem, 'gold_block');
  const diamond = getBlockStateId(schem, 'diamond_block');

  for (let y = 0; y < height; y++) {
    const min = y, max = size - 1 - y;
    for (let x = min; x <= max; x++) {
      for (let z = min; z <= max; z++) {
        // Diamond cap on top
        const sid = (y === height - 1) ? diamond : gold;
        setBlock(schem, x, y, z, sid);
      }
    }
  }

  const out = path.join(OUT_DIR, 'golden_pyramid.schem');
  fs.writeFileSync(out, await schem.write());
  console.log(`✅ golden_pyramid.schem  (${size}×${height}×${size} blocks)`);
}

// ─────────────────────────────────────────────────────────
// 2. Glass Dome  (21×11×21)
// ─────────────────────────────────────────────────────────
async function createGlassDome() {
  const radius = 10;
  const size   = radius * 2 + 1;
  const schem  = await makeSchematic(size, radius + 2, size);

  const glass = getBlockStateId(schem, 'glass');
  const stone = getBlockStateId(schem, 'stone');

  for (let y = 0; y <= radius; y++) {
    for (let x = 0; x < size; x++) {
      for (let z = 0; z < size; z++) {
        const dx = x - radius, dy = y, dz = z - radius;
        const dist = Math.sqrt(dx*dx + dy*dy + dz*dz);
        // Shell: 1.5 thick
        if (dist <= radius && dist >= radius - 1.5) {
          setBlock(schem, x, y, z, glass);
        }
      }
    }
  }
  // Stone base ring at y=0
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      const dx = x - radius, dz2 = z - radius;
      const dist = Math.sqrt(dx*dx + dz2*dz2);
      if (dist <= radius && dist >= radius - 1) {
        setBlock(schem, x, 0, z, stone);
      }
    }
  }

  const out = path.join(OUT_DIR, 'glass_dome.schem');
  fs.writeFileSync(out, await schem.write());
  console.log(`✅ glass_dome.schem  (${size}×${radius+2}×${size} blocks)`);
}

// ─────────────────────────────────────────────────────────
// 3. Stone Tower  (9×20×9)
// ─────────────────────────────────────────────────────────
async function createStoneTower() {
  const size = 9, height = 20;
  const schem = await makeSchematic(size, height, size);

  const cobble    = getBlockStateId(schem, 'cobblestone');
  const torch_sid = getBlockStateId(schem, 'stone_bricks');
  const plank     = getBlockStateId(schem, 'oak_planks');

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < size; x++) {
      for (let z = 0; z < size; z++) {
        const edge = x === 0 || x === size-1 || z === 0 || z === size-1;
        const corner = (x === 0 || x === size-1) && (z === 0 || z === size-1);
        const floor  = (y === 0 || y === height-1);

        if (corner)      { setBlock(schem, x, y, z, torch_sid); } // stone brick corners
        else if (edge)   { setBlock(schem, x, y, z, cobble);    } // cobblestone walls
        else if (floor)  { setBlock(schem, x, y, z, plank);     } // oak plank floor/ceiling
        // else interior = air
      }
    }
  }

  const out = path.join(OUT_DIR, 'stone_tower.schem');
  fs.writeFileSync(out, await schem.write());
  console.log(`✅ stone_tower.schem  (${size}×${height}×${size} blocks)`);
}

// ─────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────
async function main() {
  console.log('Generating demo schematics into ./schematics/ ...\n');
  await createGoldenPyramid();
  await createGlassDome();
  await createStoneTower();
  console.log('\nDone! Files in ./schematics/:');
  fs.readdirSync(OUT_DIR).forEach(f => {
    const size = (fs.statSync(path.join(OUT_DIR, f)).size / 1024).toFixed(1);
    console.log(`  ${f}  (${size} KB)`);
  });
}

main().catch(console.error);
