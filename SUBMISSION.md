# Checklist de rendu

## À remettre

- [x] dépôt lisible avec instructions d'installation : [README](README.md)
- [x] prototype exécutable sur au moins un dossier complet : `make setup && make model && apps/agents/scripts/get_speech_model.sh && make up` (application web, moteur réel, modèle de vision et modèle vocal), ou `python -m app.cli 1` pour le moteur seul, voir [comment le lancer](README.md#lancer-vericlaim)
- [x] schéma ou contrat de l'EvidenceStore : [le schéma du kit](contracts/evidence-store.schema.json), vérifié par [models.py](apps/agents/app/models.py)
- [x] au moins une décision avec citations vérifiables : [example-decision.json](results/example-decision.json)
- [x] score de fraude et explication des signaux : [le calcul](apps/agents/ARCHITECTURE.md#the-fraud-score), et `python -m app.cli 3`
- [x] cas d'erreur ou de revue humaine : `python -m app.cli 2`, et 65 scénarios de perturbation dans [perturbations.py](apps/agents/eval/perturbations.py)
- [x] évaluation avec protocole et chiffres : [metrics.md](results/metrics.md)
- [x] limites, coût, latence et risques : [les limites](apps/agents/ARCHITECTURE.md#limits), [la vitesse](results/metrics.md#speed)
- [x] portail de revue et tableau de bord d'évaluation (niveau avancé) : [l'application web](README.md#lapplication-web), pages `/review`, `/fraud` et `/evaluation`. La vérification du moteur FastAPI, les quatre cas officiels et l’essai sur photographie sont documentés dans le [rapport d’intégration et d’évaluation](docs/live-evaluation-report.md).
- [x] déclaration vocale : [le contrat](docs/AI_INTEGRATION.md#voice-declaration-post-claimsextract-audio) et [l'agent vocal](apps/agents/README.md#voice)
- [x] rapport technique en PDF : [le rapport](AXA_HackShield_Team_Osiris_VeriClaim_Report.pdf) (en anglais)
- [x] présentation de 5 à 8 minutes : [le texte et la démo](PRESENTATION.md), aussi [en anglais](PRESENTATION.en.md)
- [x] aucune donnée personnelle ni secret dans le dépôt (vérifié sur tout l'historique Git le 10 décembre 2026)

Vérification de la version candidate, commandes de lancement et limites mesurées : [rapport final](docs/release-readiness.md).

## Vérification finale (10 décembre 2026)

Rejouée sur un clone neuf de `integration/osiris-live` (commit `b4e0a59`, plus la correction ci-dessous), dans un environnement jetable séparé de nos données, avec les commandes du [README](README.md#lancer-vericlaim).

| Vérification | Résultat constaté |
|---|---|
| Installation | `make setup` crée `.env` (mode 600) et génère les 3 secrets ; `make model` vérifie les sommes SHA-256 du modèle ; `make install` en 22 s |
| Tests et builds | `make check` : schéma Prisma et Compose valides, ESLint, TypeScript, 96 tests web, 1 853 tests du moteur, build de production. `make test-e2e` : les 8 suites HTTP et base de données passent, 0 échec |
| Démarrage réel | `make up` sur une base vide : 9 migrations, administrateur créé, moteur et modèle de vision sains, « READY, LIVE MODE » (multimodal) |
| Mode fictif | `make mock` : « READY, MOCK MODE », résultats marqués Mock ; retour au mode réel avec `make up` |
| Quatre cas officiels | 001 couvert / automatique, 002 indéterminé / revue humaine, 003 indéterminé / revue fraude (risque élevé), 004 non couvert / automatique, produits par le vrai moteur |
| Traçabilité | Les 4 EvidenceStore respectent le schéma officiel. Les 29 références des assertions et les 23 références fraude et cohérence désignent toutes une preuve existante. Les clauses citées sont exactement celles des assertions |
| Vision réelle | Une photo envoyée par l'application donne un fait `vision-model` (confiance 0,60) en 9 s, et le dossier part en revue humaine. `make vision-check` : réponses du modèle en 13,7 s et 17,4 s |
| Évaluation | `make eval` : un nouveau benchmark réel, 4 cas sur 4. `make stress` : 65 cas sur 65, 300 combinaisons sur 300 |
| Authentification et revue | 401 sans session, 403 depuis une autre origine, mauvais mot de passe refusé, cookie HttpOnly. La revue humaine du cas 002 est enregistrée et ne modifie pas le résultat de l'IA |
| Persistance | Nombres identiques après le mode fictif, `make down` et `make up`. Sauvegarde avec sommes de contrôle valides ; restauration identique dans un projet séparé (37 dossiers, 70 fichiers) |
| Dépôt | Aucun secret réel dans l'historique, aucun fichier `.env` commité, aucun jeu de données ni poids de modèle suivi |

Défaut trouvé et corrigé : sur une installation neuve, `make setup` créait le dossier du modèle illisible pour le conteneur de vision, qui redémarrait en boucle (`make up` annonçait bien « DEGRADED »). `make setup` règle maintenant ses droits, et `make up` refuse de démarrer tant qu'ils sont faux.

Pas encore fait : l'intégration continue GitHub n'a pas tourné sur cette version (elle se lance à l'ouverture de la demande de fusion vers `BRANCH_Osiris`), et personne n'a refait la démonstration chronométrée à l'écran.

Limites connues de la version : une nouvelle photo prend de 9 à 17 s sur processeur pour un budget de 14 s (la première après le démarrage peut dépasser, et part alors en revue humaine) ; le moteur garde ses tâches en mémoire et ne donne pas la version du modèle ; une seule instance web et un seul moteur ; l'application n'écoute que sur cette machine. Détails : [le déploiement](docs/DEPLOYMENT.md#known-deployment-limitations).

## Ajouté après cette vérification

- La déclaration vocale : une 10e migration, un modèle vocal à télécharger et l'endpoint `POST /claims/extract-audio`. Essai complet dans l'application : un enregistrement en français devient un dossier couvert, à 1 550 €.
- Tests : 1 945 pour le moteur et 104 pour l'application web.
- La connexion se débloque après 60 secondes, au lieu de 15 minutes.
- Sur un ordinateur sans GPU, une photo peut recevoir 45 s au lieu de 14 s (`LLM_TIMEOUT_S` dans `.env`). Le dossier dépasse alors 15 s.

## Format de démonstration

Les commandes se lancent dans `apps/agents`, voir [comment le lancer](README.md#lancer-vericlaim).

| Étape | Ce que nous montrons |
|---|---|
| 1. Présenter le dossier entrant | Le cas 001 : [sa déclaration](data/synthetic-dataset/claims.json), [son devis](data/sample-claim/repair-estimate.txt) et [son dessin](data/sample-claim/damage-left-side.svg) |
| 2. Montrer les sorties des spécialistes | `python -m app.cli 1` : les fichiers lus et les raisons |
| 3. Montrer l'EvidenceStore et les identifiants de preuves | `python -m app.cli 1 --json` : la partie `evidence_store` |
| 4. Afficher la décision, les citations et le score de fraude | `python -m app.cli 3` : le cas suspect, avec ses signaux |
| 5. Exécuter un cas dégradé | `python -m app.cli 2` : il n'y a pas de devis, donc une personne doit regarder |

Dans [l'application web](README.md#lapplication-web), les mêmes étapes se suivent à l'écran : le dossier et ses pièces, le graphe des preuves, la décision avec ses citations, le score de fraude, puis la revue humaine. Juste avant, `make demo` vérifie la configuration, le modèle, les services, l'administrateur, les contrats et les quatre dossiers, puis donne l'adresse.

Pour tout montrer d'un coup, `python -m eval.demo` présente cinq dossiers en français. Voir [la présentation](PRESENTATION.md).

## Questions de soutenance

### Quelle partie est déterministe et quelle partie est probabiliste ?

Deux modèles sont probabilistes, et aucun ne décide :

- le modèle de vision (Qwen3-VL-2B), qui lit les vraies photos. Il remplit un formulaire de 4 champs ;
- le modèle vocal (Whisper small), qui écrit ce que dit le client. Une personne vérifie avant d'enregistrer le dossier.

Tout le reste est déterministe : la lecture des champs dans le texte, la lecture du devis, le contrat, les contradictions, le score de fraude, la décision et la lettre. Les mêmes faits donnent toujours la même décision.

### Comment empêchez-vous l'arbitre d'utiliser une pièce brute ?

L'arbitre reçoit seulement l'EvidenceStore et la liste des fichiers illisibles. Il n'a aucun chemin vers un fichier.

Un test le prouve : il supprime les pièces avant la décision, et la réponse ne change pas (`test_the_arbiter_is_blind`, dans [test_official_cases.py](apps/agents/tests/test_official_cases.py)).

### Comment détectez-vous une citation inventée ?

Chaque raison cite des identifiants de preuves. Avant d'envoyer la décision, [citations.py](apps/agents/app/citations.py) vérifie que chacun existe dans l'EvidenceStore.

Si une preuve n'existe pas, rien n'est payé, l'erreur `citation_invalid` est notée et une personne prend le dossier. Sur les quatre cas officiels exécutés par FastAPI, les 26 citations de premier niveau et les 29 références des assertions existent dans l’EvidenceStore. [Résultats du benchmark](results/live-benchmark-2026-12-10.json)

### Quels cas doivent obligatoirement être transmis à un humain ?

Un dossier que le contrat refuse clairement est refusé sans attendre. Sinon, une personne décide quand :

- les faits se contredisent, ou le score de fraude atteint 0,50 (revue fraude) ;
- une pièce manque, est illisible ou laisse un doute ;
- le contrat ne décrit pas ce type de sinistre ;
- la décision s'appuie sur une vraie photo ;
- le montant dépasse 5000 € ;
- une citation est invalide.

### Qu'avez-vous mesuré, et quelles erreurs restent non mesurées ?

Mesuré, dans [metrics.md](results/metrics.md) :

- les décisions : 36 sur 40 au premier essai, 40 sur 40 après correction, avec nos dessins considérés comme sûrs. Envoyés par l'API comme un vrai client, 24 sur 40, et les 16 autres vont à une personne ;
- la fraude : 8 dossiers suspects sur 10 trouvés au premier essai, et 0 client honnête sur 20 envoyé en revue fraude ;
- les photos : les 20 voitures abîmées sont reconnues, mais le modèle a vu un dégât sur 4 photos sans dégât sur 30 au premier essai, et sur 1 photo sur 59 avec une meilleure question ;
- les preuves, la vitesse, les pannes et les fichiers cassés.

Pas encore mesuré :

- de vrais dossiers, ou des dossiers écrits par quelqu'un d'autre que nous ;
- de vrais clients au téléphone : la voix n'a été testée qu'avec des voix d'ordinateur ;
- une photo qui ne montre pas la voiture du client ;
- le même dossier envoyé deux fois ;
- les poids du score de fraude, que nous avons choisis nous-mêmes.
