<script setup lang="ts">
import BoardPage from './components/BoardPage.vue'
import HomePage from './components/HomePage.vue'
import { home } from './memory'

// Two kinds of pages, so there is no router: links load the page again.
const board = /^b\/([a-z0-9]{16})$/.exec(location.pathname.slice(home.length))?.[1]
</script>

<template>
  <BoardPage v-if="board" :id="board" />
  <HomePage v-else />
</template>
