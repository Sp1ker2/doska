<script lang="ts">
const icons = {
  select: 'M5 3l14 8-6 1.6L10 19z',
  hand: 'M8 12V6.5a1.5 1.5 0 013 0V11m0-6a1.5 1.5 0 013 0v6m0-4.500a1.500 1.500 0 013 0V14c0 4-2 7-6 7-3 0-4.500-1.500-6-4l-2-3.500c-.8-1.500 1-2.500 2-1.500L8 14',
  pen: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  rect: 'M4 6h16v12H4z',
  ellipse: 'M12 6c5 0 8.500 2.500 8.500 6s-3.500 6-8.500 6-8.500-2.500-8.500-6S7 6 12 6z',
  diamond: 'M12 4l9 8-9 8-9-8z',
  arrow: 'M4 19L19 5M10 5h9v9',
  note: 'M5 4h14v11l-5 5H5zM19 15h-5v5',
  text: 'M5 7V5h14v2M12 5v14M9 19h6',
  eraser: 'M9 19l-5-5 9-9 6 6-8 8zM8 10l6 6M9 19h11',
  undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 010 10h-3',
  redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 000 10h3',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v5M14 11v5',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
  fill: 'M4 6h16v12H4zM4 13l7-7M7 18L19 6M13 18l7-7',
  play: 'M7 4l13 8-13 8z',
  pause: 'M8 5v14M16 5v14',
  sun: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500L19 19M19 5l-1.500 1.500M6.500 17.500L5 19',
  moon: 'M20 14A8.500 8.500 0 0110 4a8.500 8.500 0 1010 10z',
} as const
export type IconName = keyof typeof icons
</script>

<script setup lang="ts">
defineProps<{ name: IconName }>()
</script>

<template>
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="icons[name]" /></svg>
</template>
