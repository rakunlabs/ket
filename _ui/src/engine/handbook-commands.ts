// The handbook query: expert notes too long for the guide (robot design:
// actuators, mechanics, kinematics, sizing, electronics, failure modes,
// workflows; batteries: chemistries, sizing, safety, charging, mounting),
// read by topic when a task needs them.

import { z } from 'zod'

import { BATTERIES } from './handbook/batteries'
import { ROBOTICS } from './handbook/robotics'
import { define } from './registry'

const BOOKS: Record<string, Record<string, { title: string; text: string }>> = { robotics: ROBOTICS, batteries: BATTERIES }

define({
  name: 'handbook',
  group: 'query',
  kind: 'query',
  description:
    'Read expert design notes by topic. robotics: rules (the ten rules first), morphologies (wheeled, tracked, legged, arms: DOF, link ratios, servo class per robot size), actuators (servo/bus servo/BLDC/stepper datasheet table, splines, PWM and bus protocols), mechanical (opposite-side bearings, U-brackets, hard stops, feet, body plates, inserts, print orientation, materials, printed gears/planetary/cycloidal/strain-wave/belts), kinematics (closed-form leg IK, workspace, gaits and duty factors, stability margin, Jansen and Klann dimensions, four-bar rules), sizing (joint torque, worked examples, arm torque, battery, regulators, wire gauge, brownouts), electronics (controllers, PCA9685, connectors, IMU, protection, PCB layout for servo power), sensing (arm cameras: wrist vs scene camera for LeRobot-style learning, mounts, interfaces, hand-eye calibration, force from motor current, when an IMU is needed, compute and power for Pi 5 / Jetson), arms (arm rules, grippers, QDD BLDC arms: layouts, mass near the base, counterbalance, brakes, CAN, power, safety), failures (failure modes and the checks that catch them), workflows (step-by-step checklists for hexapod, quadruped, arm, linkage walker), assembly (what holds each part: hole stacks with inserts/nuts and screw lengths, servo tabs and horns, body plates and standoffs, board mounting, battery, service access, the checks before calling a design done), references. Without topic: the list. Read rules, assembly and the workflow for the robot type before designing one. batteries (book "batteries", for anything battery powered: robots, handhelds, IoT): rules, chemistries (Li-ion, LiPo, LiHV, LiFePO4, NiMH, alkaline, coin: voltages per cell, energy, temperatures, life), sizing (runtime, C-rate, internal resistance and sag, worked examples), safety (PCM/BMS, balancing, fuses, storage, UN38.3 shipping), charging (CC/CV, charger ICs with LCSC numbers, power path, balance charging), wiring (connectors, wire gauge, switches), mounting (holders, trays, straps, pouches, venting, service access), pcb (reverse polarity, fuse, voltage sense, charger layout, balance connector), references.',
  args: z.object({
    book: z.enum(['robotics', 'batteries']).optional().describe('Default robotics; batteries for power sources of any design'),
    topic: z.string().optional().describe('Topic key; omit for the list'),
    find: z.string().optional().describe('Words to search for across the book; returns matching paragraphs with their topic'),
  }),
  examples: [{ topic: 'rules' }, { topic: 'workflows' }, { find: 'PCA9685' }, { book: 'batteries', topic: 'sizing' }],
  async run(_ctx, a) {
    const book = BOOKS[a.book ?? 'robotics']
    if (a.find) {
      const words = a.find.toLowerCase().split(/\s+/).filter(Boolean)
      const hits: { topic: string; text: string }[] = []
      for (const [k, t] of Object.entries(book)) {
        for (const para of t.text.split(/\n\s*\n/)) {
          const low = para.toLowerCase()
          if (words.every((w) => low.includes(w))) hits.push({ topic: k, text: para })
        }
      }
      if (!hits.length) throw new Error(`nothing matches "${a.find}"; try fewer or other words, or read a topic: ${Object.keys(book).join(', ')}`)
      return { find: a.find, count: hits.length, hits: hits.slice(0, 12), ...(hits.length > 12 ? { more: hits.length - 12 } : {}) }
    }
    if (!a.topic) return { topics: Object.entries(book).map(([k, t]) => ({ topic: k, title: t.title })) }
    const t = book[a.topic]
    if (!t) throw new Error(`no topic "${a.topic}"; topics are: ${Object.keys(book).join(', ')}`)
    return { topic: a.topic, title: t.title, text: t.text }
  },
})
