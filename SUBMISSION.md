# Checklist de rendu

## À remettre

- [x] dépôt lisible avec instructions d'installation : [README](README.md)
- [x] prototype exécutable sur au moins un dossier complet : `python -m app.cli 1`, voir [comment le lancer](README.md#lancer-vericlaim)
- [x] schéma ou contrat de l'EvidenceStore : [le schéma du kit](contracts/evidence-store.schema.json), vérifié par [models.py](apps/agents/app/models.py)
- [x] au moins une décision avec citations vérifiables : [example-decision.json](results/example-decision.json)
- [x] score de fraude et explication des signaux : [le calcul](apps/agents/ARCHITECTURE.md#the-fraud-score), et `python -m app.cli 3`
- [x] cas d'erreur ou de revue humaine : `python -m app.cli 2`, et 65 scénarios de perturbation dans [perturbations.py](apps/agents/eval/perturbations.py)
- [x] évaluation avec protocole et chiffres : [metrics.md](results/metrics.md)
- [x] limites, coût, latence et risques : [les limites](apps/agents/ARCHITECTURE.md#limits), [la vitesse](results/metrics.md#speed)
- [x] portail de revue et tableau de bord d'évaluation (niveau avancé) : [l'application web](README.md#lapplication-web), pages `/review`, `/fraud` et `/evaluation`. La vérification du moteur FastAPI, les quatre cas officiels et l’essai sur photographie sont documentés dans le [rapport d’intégration et d’évaluation](docs/live-evaluation-report.md).
- [x] présentation de 5 à 8 minutes : [le texte et la démo](PRESENTATION.md)
- [x] aucune donnée personnelle ni secret dans le dépôt

Vérification de la version candidate, commandes de lancement et limites mesurées : [rapport final](docs/release-readiness.md).

## Format de démonstration

Les commandes se lancent dans `apps/agents`, voir [comment le lancer](README.md#lancer-vericlaim).

| Étape | Ce que nous montrons |
|---|---|
| 1. Présenter le dossier entrant | Le cas 001 : [sa déclaration](data/synthetic-dataset/claims.json), [son devis](data/sample-claim/repair-estimate.txt) et [son dessin](data/sample-claim/damage-left-side.svg) |
| 2. Montrer les sorties des spécialistes | `python -m app.cli 1` : les fichiers lus et les raisons |
| 3. Montrer l'EvidenceStore et les identifiants de preuves | `python -m app.cli 1 --json` : la partie `evidence_store` |
| 4. Afficher la décision, les citations et le score de fraude | `python -m app.cli 3` : le cas suspect, avec ses signaux |
| 5. Exécuter un cas dégradé | `python -m app.cli 2` : il n'y a pas de devis, donc une personne doit regarder |

Dans [l'application web](README.md#lapplication-web), les mêmes étapes se suivent à l'écran : le dossier et ses pièces, le graphe des preuves, la décision avec ses citations, le score de fraude, puis la revue humaine.

Pour tout montrer d'un coup, `python -m eval.demo` présente cinq dossiers en français. Voir [la présentation](PRESENTATION.md).

## Questions de soutenance

### Quelle partie est déterministe et quelle partie est probabiliste ?

Une seule partie est probabiliste : le modèle de vision (Qwen3-VL-2B), qui lit les vraies photos. Il remplit un formulaire de 4 champs et ne décide rien.

Tout le reste est déterministe : la lecture du devis, le contrat, les contradictions, le score de fraude, la décision et la lettre. Les mêmes faits donnent toujours la même décision.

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
- une photo qui ne montre pas la voiture du client ;
- le même dossier envoyé deux fois ;
- les poids du score de fraude, que nous avons choisis nous-mêmes.
