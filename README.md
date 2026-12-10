# VeriClaim

VeriClaim aide un assureur à traiter un sinistre automobile. Il lit la déclaration, écrite ou parlée, le devis et les photos, puis propose une décision. Chaque raison cite ses preuves, et les cas douteux vont à une personne.

> **Le modèle lit, les règles décident.** Un modèle regarde les photos, un autre écrit ce que dit le client. La décision vient de règles écrites, donc elle peut toujours être expliquée.

Le rapport technique complet est dans [ce PDF](AXA_HackShield_Team_Osiris_VeriClaim_Report.pdf) (en anglais).

## Nos résultats

| Ce que nous avons mesuré | Résultat |
|---|---|
| 40 nouveaux dossiers, au premier essai | **36 sur 40 (90 %)** |
| Les mêmes dossiers, après correction de nos erreurs, avec nos dessins considérés comme sûrs | 40 sur 40 |
| Les mêmes dossiers, envoyés par l'API comme un vrai client | 24 sur 40, les 16 autres vont à une personne |
| Les 4 cas du kit | 4 sur 4 |
| Dossiers suspects envoyés en revue fraude, au premier essai | 8 sur 10 |
| Clients honnêtes envoyés en revue fraude | 0 sur 20 |
| Preuves citées qui n'existent pas | 0 sur 357 |
| Temps d'un dossier sans vraie photo | moins de 0,1 seconde |
| Temps d'un dossier avec de vraies photos, sur le GPU du Mac | 12,9 secondes au maximum |
| Temps d'une nouvelle photo dans Docker, sans GPU | 9 à 28 secondes |
| Temps d'une déclaration vocale de 15 secondes, dans Docker | 3 à 11 secondes |
| Coût par dossier | 0 € d'API : tout tourne sur notre ordinateur |

Le premier essai est le score honnête. Après correction, nous connaissons déjà les dossiers. Par l'API, un dessin que nous ne connaissons pas n'est jamais cru : une personne regarde, et rien n'est payé ni refusé par erreur. Le détail et toutes nos erreurs sont dans [le rapport de mesures](results/metrics.md).

## Lancer VeriClaim

Tout se lance depuis la racine du dépôt, avec `make` : inutile d'entrer dans `apps/web` ou `apps/agents`. Il faut Docker (avec Compose v2), Make, Bash et `curl`. `make` seul affiche toutes les commandes. Cette suite, sans le modèle vocal ajouté depuis, a été rejouée sur un clone neuf le 10 décembre 2026 ([vérification de la version](docs/release-readiness.md)).

```bash
git clone --branch BRANCH_Osiris https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge.git
cd HackShield-Graduate-Hackathon-2026-Data-AI-Challenge
make setup    # vérifie les prérequis, crée .env depuis .env.example et génère les secrets
make model    # télécharge et vérifie le modèle de vision (environ 1,6 Go, reprend s'il s'arrête)
apps/agents/scripts/get_speech_model.sh   # télécharge le modèle vocal (484 Mo), avant make up
make up       # mode réel : PostgreSQL, migrations, FastAPI, modèle de vision et application web
```

Ouvrir `http://localhost:3000` et se connecter avec `ADMIN_EMAIL` (par défaut `admin@vericlaim.example`) et le mot de passe généré : `grep '^ADMIN_PASSWORD=' .env`. Le premier `make up` construit les images (quelques minutes), applique les 10 migrations, puis charge et analyse les quatre cas du kit ; il s'arrête avec une erreur si le moteur ou le modèle de vision n'est pas prêt, au lieu d'annoncer un succès. `make health` dit en une ligne si l'application est prête : moteur réel avec vision, moteur réel sans vision (dégradé : les photos partent en revue humaine), ou moteur fictif.

Sans le modèle vocal, tout marche sauf la déclaration vocale. Sur un ordinateur sans GPU, donnez plus de temps aux photos : mettez `LLM_TIMEOUT_S=45` et `AI_ENGINE_POLL_TIMEOUT_MS=60000` dans `.env`, puis relancez `make up`. Après un `git pull`, lancez `make build` avant `make up`.

| Besoin | Commande |
| --- | --- |
| Préparer la démonstration du jury (toutes les vérifications, puis l'adresse) | `make demo` |
| Travailler sans IA : moteur fictif, résultats marqués « Mock » | `make mock` |
| Arrêter (les données sont gardées) | `make down` |
| Mesurer le vrai moteur sur les 4 cas, dans l'application | `make eval` |
| Robustesse : 65 perturbations et 300 combinaisons | `make stress` |
| Une vraie requête au modèle de vision, chronométrée | `make vision-check PHOTO=voiture.jpg` |
| Tous les tests (application en mode fictif, sur une base jetable) | `make install`, puis `make test` |
| Développer avec rechargement à chaud | `make install`, puis `make dev` |
| Sauvegarder / restaurer dans un projet séparé | `make backup` / `make restore BACKUP=…` |

Un seul fichier de configuration : le `.env` à la racine (jamais commité). `.env.example` documente chaque réglage. Docker Compose, Next.js, Prisma, les tests et FastAPI lisent tous ce fichier ; dans Docker, chaque service ne reçoit que ses propres variables, et le moteur d'IA ne voit aucun mot de passe. Détails, dépannage et limites : [le déploiement](docs/DEPLOYMENT.md) et [l'intégration de l'IA](docs/AI_INTEGRATION.md).

### Le moteur seul, sans Docker

Il faut Python 3.12, 3.13 ou 3.14. `make install-agents` crée l'environnement Python, puis :

```bash
make test-agents                                   # les tests du moteur
(cd apps/agents && .venv/bin/python -m app.cli)    # les 4 cas du kit
```

`python -m app.cli` traite les 4 cas du kit et doit finir par :

```text
4 of 4 kit cases match the expected results.
```

`python -m app.cli 1` montre un dossier en entier, avec les preuves, la décision et la lettre. Le modèle de vision n'est pas nécessaire pour ces commandes. Pour lire de vraies photos ou lancer l'API seule, voir [le guide du service](apps/agents/README.md).

### L'application web

L'application web (`apps/web`, Next.js et PostgreSQL) est l'espace de travail du gestionnaire : saisie, import et déclaration vocale des dossiers, stockage privé des pièces, graphe des preuves, explorateur de contradictions, revue humaine et revue fraude, et laboratoire d'évaluation. Avec `make up`, elle utilise le vrai moteur (`apps/agents`) et le modèle de vision (llama.cpp sur le processeur) ; ces deux services restent privés, seul le conteneur web peut les joindre. Avec `make mock`, ses résultats vérifient le parcours, pas la qualité de l'IA, et sont marqués « Mock ».

## Comment ça marche

1. **Lire.** Des agents lisent la déclaration, le devis et les photos. Si le client parle, Whisper écrit ses mots, des règles remplissent le formulaire, et une personne vérifie avant d'enregistrer.
2. **Noter.** Chaque fait est noté dans l'EvidenceStore, avec un identifiant et sa source.
3. **Comparer.** VeriClaim cherche les contradictions et calcule un risque de fraude.
4. **Décider.** L'arbitre applique le contrat. Il ne voit que l'EvidenceStore, jamais les pièces.
5. **Vérifier.** Une décision qui cite une preuve inexistante est rejetée.
6. **Écrire.** VeriClaim prépare une lettre pour le client.

Les règles, les choix techniques et les erreurs sont expliqués dans [l'architecture](apps/agents/ARCHITECTURE.md) (en anglais).

## Nos limites

- Les photos du kit sont des dessins avec du texte, donc faciles à lire.
- Le modèle peut voir un dégât qui n'existe pas : sur 4 photos sur 30 au premier essai, sur 1 photo sur 59 avec une meilleure question. Une personne vérifie donc toujours avant de payer.
- Nous ne savons pas si une photo montre bien la voiture du client.
- Nous ne voyons pas si le même dossier est envoyé deux fois.
- Nos tests sont petits, et nous les avons écrits nous-mêmes.
- Sur un processeur, une nouvelle photo prend de 9 à 28 s, et le délai par défaut est de 14 s par dossier. Une photo trop lente est signalée illisible et le dossier part en revue humaine. Le délai se règle dans `.env` (voir plus haut).
- La voix n'a été testée qu'avec des voix d'ordinateur, en français et en anglais. En arabe, nous donnons seulement le texte. Une date sans année reste vide.
- Le moteur garde ses tâches en mémoire (une heure, perdues s'il redémarre) et ne donne pas la version du modèle : les benchmarks indiquent donc une provenance « UNKNOWN ».
- L'application écoute seulement sur cette machine (`127.0.0.1`). Pour l'ouvrir à d'autres, il faut un proxy HTTPS.

La liste complète est dans [l'architecture](apps/agents/ARCHITECTURE.md#limits) et [le déploiement](docs/DEPLOYMENT.md#known-deployment-limitations).

## Les dossiers

| Dossier | Contenu |
|---|---|
| [`apps/agents/`](apps/agents) | Le service d'IA : agents, règles, API, tests |
| [`apps/web/`](apps/web) | L'application web : dossiers, pièces, preuves, revue humaine et fraude, évaluation |
| [`results/`](results) | Nos mesures et un exemple de décision |
| [`contracts/`](contracts) | Le schéma de l'EvidenceStore |
| [`data/`](data) | Les données du kit |
| [`hackshield/`](hackshield) | Notre premier prototype, remplacé par `apps/agents/` |

## Pour le jury

[La checklist de rendu](SUBMISSION.md) donne nos réponses et les liens vers les preuves. [Le rapport technique](AXA_HackShield_Team_Osiris_VeriClaim_Report.pdf) explique tout en six pages (en anglais). [La présentation](PRESENTATION.md) donne le texte de notre passage et la démo, aussi [en anglais](PRESENTATION.en.md) avec [ses diapositives](<VeriClaim _ Team Orisis at HackShield 2026.pdf>). Avant la démonstration, `make demo` vérifie la configuration, le modèle, les services, le compte administrateur, les contrats et les quatre dossiers, puis donne l'adresse.

Les documents du kit : [sujet](BRIEF.md), [architecture demandée](ARCHITECTURE.md), [grille de notation](EVALUATION.md), [guide de notation](EVALUATOR_GUIDE.md), [résultats attendus](RESULTS_EXPECTATIONS.md), [données](DATASETS.md), [organisation](COLLABORATION.md).

## Données et licences

Tous les dossiers de ce dépôt sont inventés. Il ne contient aucune photo de voiture.

| Source | Utilisation | Licence indiquée |
|---|---|---|
| [COCO Car Damage](https://www.kaggle.com/datasets/lplenka/coco-car-damage-detection-dataset) | Photos de voitures abîmées, pour tester le modèle | CC0 sur Kaggle |
| [Voitures d'occasion](https://www.kaggle.com/datasets/boulahchichenadir/algerian-used-cars) | Photos de voitures sans dégât, pour tester le modèle | CC0 sur Kaggle |
| [Qwen3-VL-2B](https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF) | Modèle de vision | Apache 2.0 |
| [Whisper small](https://huggingface.co/Systran/faster-whisper-small) | Modèle vocal | MIT |
