# Flamme Rouge

Version web du jeu de course cycliste Flamme Rouge, pour jouer entre amis : course d'un jour ou Tour à étapes, spécialistes, équipes de l'ordinateur et échappée.

- `index.html` : tout le jeu (plateau, règles, IA), sans étape de compilation.
- `studio.html` : Studio de création de parcours (les joueurs dessinent leurs étapes et les proposent à l'administrateur).
- `api/db.js` : petit serveur de parties (fonction Vercel) qui garde les parties en ligne dans une base Upstash Redis.

## Mise en ligne sur Vercel

1. Importer ce dépôt dans Vercel (Framework Preset : Other, pas de commande de build).
2. Dans le projet Vercel, onglet Storage : créer une base Upstash Redis (offre gratuite) et la relier au projet.
3. Dans Settings > Environment Variables, ajouter `ADMIN_CODE` : le code secret qui ouvre l'espace administrateur du Studio.
4. Redéployer le projet pour que les variables `KV_REST_API_URL` et `KV_REST_API_TOKEN` soient prises en compte.

Chaque modification poussée sur `main` est publiée automatiquement. Une partie est effacée 14 jours après sa dernière modification.
