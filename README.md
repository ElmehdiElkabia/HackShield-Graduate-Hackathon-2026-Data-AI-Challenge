# VeriClaim

VeriClaim aide un assureur à traiter un sinistre automobile. Il lit la déclaration, le devis et les photos, puis propose une décision. Chaque raison cite ses preuves, et les cas douteux vont à une personne.

> **Le modèle lit, les règles décident.** Le modèle de vision regarde seulement les photos. La décision vient de règles écrites, donc elle peut toujours être expliquée.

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
| Temps d'un dossier avec de vraies photos | 12,9 secondes au maximum |
| Coût par dossier | 0 € d'API : tout tourne sur notre ordinateur |

Le premier essai est le score honnête. Après correction, nous connaissons déjà les dossiers. Par l'API, un dessin que nous ne connaissons pas n'est jamais cru : une personne regarde, et rien n'est payé ni refusé par erreur. Le détail et toutes nos erreurs sont dans [le rapport de mesures](results/metrics.md).

## Lancer VeriClaim

Il faut Python 3.12, 3.13 ou 3.14. Testé sur macOS avec Python 3.14.

```bash
cd apps/agents
python3.14 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
pytest
python -m app.cli
```

`pytest` lance les tests. `python -m app.cli` traite les 4 cas du kit et doit finir par :

```text
4 of 4 kit cases match the expected results.
```

Pour voir un dossier en entier, avec les preuves, la décision et la lettre :

```bash
python -m app.cli 1
```

Le modèle de vision n'est pas nécessaire pour ces commandes. Pour lire de vraies photos ou lancer l'API, voir [le guide du service](apps/agents/README.md).

### L'application web

L'application web (`apps/web`, Next.js et PostgreSQL) est l'espace de travail du gestionnaire : saisie et import des dossiers, stockage privé des pièces, graphe des preuves, explorateur de contradictions, revue humaine et revue fraude, et laboratoire d'évaluation. Il faut Docker.

```bash
cp .env.example .env            # puis remplir les valeurs, voir docs/DEPLOYMENT.md
docker compose build web migrations
docker compose up -d --wait
```

Ouvrir `http://localhost:3000` et se connecter avec le compte administrateur. Les quatre cas du kit sont chargés au démarrage. Par défaut, l'application utilise un moteur fictif : ses résultats vérifient le parcours, pas la qualité de l'IA, et sont marqués « Mock ».

Pour utiliser le vrai moteur (`apps/agents`) et le modèle de vision (llama.cpp sur le processeur), télécharger le modèle avec `apps/agents/scripts/get_model.sh`, mettre `AI_ENGINE_MODE=live` et `AI_ENGINE_URL=http://agents:8000` dans `.env`, puis :

```bash
docker compose --profile live up -d --build --wait
```

Les deux services restent privés : seul le conteneur web peut les joindre. Détails : [le déploiement](docs/DEPLOYMENT.md) et [l'intégration de l'IA](docs/AI_INTEGRATION.md).

## Comment ça marche

1. **Lire.** Des agents lisent la déclaration, le devis et les photos.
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

La liste complète est dans [l'architecture](apps/agents/ARCHITECTURE.md#limits).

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

[La checklist de rendu](SUBMISSION.md) donne nos réponses et les liens vers les preuves. [La présentation](PRESENTATION.md) donne le texte de notre passage et la démo.

Les documents du kit : [sujet](BRIEF.md), [architecture demandée](ARCHITECTURE.md), [grille de notation](EVALUATION.md), [guide de notation](EVALUATOR_GUIDE.md), [résultats attendus](RESULTS_EXPECTATIONS.md), [données](DATASETS.md), [organisation](COLLABORATION.md).

## Données et licences

Tous les dossiers de ce dépôt sont inventés. Il ne contient aucune photo de voiture.

| Source | Utilisation | Licence indiquée |
|---|---|---|
| [COCO Car Damage](https://www.kaggle.com/datasets/lplenka/coco-car-damage-detection-dataset) | Photos de voitures abîmées, pour tester le modèle | CC0 sur Kaggle |
| [Voitures d'occasion](https://www.kaggle.com/datasets/boulahchichenadir/algerian-used-cars) | Photos de voitures sans dégât, pour tester le modèle | CC0 sur Kaggle |
| [Qwen3-VL-2B](https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF) | Modèle de vision | Apache 2.0 |
