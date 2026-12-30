import { createRouter, createWebHistory } from 'vue-router'
import JoinView from '@/views/JoinView.vue'
import NotesView from '@/views/NotesView.vue'
import SettingsView from '@/views/SettingsView.vue'
import { JOIN_PATH } from '@/sync/invitation'

/**
 * La note ouverte est dans `?note=…` : sur téléphone, le bouton retour ramène donc à la liste.
 */
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/notes' },
    { path: '/notes', name: 'all', component: NotesView },
    { path: '/favoris', name: 'favorites', component: NotesView },
    { path: '/corbeille', name: 'trash', component: NotesView },
    { path: '/carnet/:id', name: 'notebook', component: NotesView },
    { path: '/tag/:tag', name: 'tag', component: NotesView },
    { path: '/partage/:id', name: 'share', component: NotesView },
    { path: JOIN_PATH, name: 'join', component: JoinView },
    { path: '/reglages', name: 'settings', component: SettingsView },
    { path: '/:rest(.*)', redirect: '/notes' },
  ],
})
