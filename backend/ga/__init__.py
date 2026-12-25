# This software is licensed under a dual-license model:
# 1. Under the Affero General Public License (AGPL) for open-source use.
# 2. With additional terms tailored to individual users (e.g., traders and investors):
#
#    - Individual users may use this software for personal profit (e.g., trading/investing)
#      without releasing proprietary strategies.
#
#    - Redistribution, public tools, or commercial use require compliance with AGPL
#      or a commercial license. Contact: license@tradiny.com
#
# For full details, see the LICENSE.md file in the root directory of this project.

from __future__ import annotations

import warnings

warnings.filterwarnings("ignore", module=r"pygad\..*")
import random
import pygad
import logging

from typing import Any, cast

from app.fetcher import BlockingFetcher

from ga.gene import Gene
from ga.genetic_indicator import GeneticIndicatorFactory
from ga.fitness.oscillator import OscillatorFitness
from ga.async_websocket import AsyncWebsocketConnection


class GA:

    def __init__(
        self,
        num_generations,
        sol_per_pop,
        mutation_num_genes,
        gene_space,
        initial_population,
        fitness,
        parallel_processing=["thread", 4],
        other_settings={},
        log=None,
        debug=True,
    ):
        self.num_generations = num_generations
        self.sol_per_pop = sol_per_pop
        self.mutation_num_genes = mutation_num_genes
        self.gene_space = gene_space
        self.initial_population = initial_population
        self.fitness = fitness
        self.parallel_processing = parallel_processing
        self.other_settings = other_settings
        self.fetcher = BlockingFetcher(int(parallel_processing[1]))

        # pygad's best_solution() returns (solution, fitness, solution_genes);
        # solution is a list of per-gene values (int | float | str). The pygad
        # stubs annotate the return as tuple[None, None, None], so the unpacked
        # values need a cast at this boundary.
        best_solution: list[float | int | str] | None = None
        self.best_solution = best_solution
        best_fitness: float | None = None
        self.best_fitness = best_fitness
        self.log = log
        self.debug = debug

    def run(self):
        if self.log:
            self.log("Running GA")

        num_generations = self.num_generations
        gene_space = self.gene_space
        num_genes = len(gene_space)
        initial_population = self.initial_population

        num_parents_mating = int(self.sol_per_pop / 2)
        # if num_parents_mating < 2: num_parents_mating = 2
        # if self.sol_per_pop < num_parents_mating: num_parents_mating = self.sol_per_pop

        def on_generation(ga_instance):
            if self.debug and self.log:
                best_solution, best_fitness, _ = ga_instance.best_solution()
                self.log(
                    f"Generation {ga_instance.generations_completed}/{self.num_generations} | "
                    f"Best fitness: {best_fitness} | "
                    f"Best solution: {best_solution}"
                )

            # pygad's stubs annotate best_solution() as tuple[None, None, None];
            # at runtime it returns (solution, fitness, idx).
            best_solution, fitness, _ = cast(
                "tuple[list[float | int | str], float, int]",
                ga_instance.best_solution(),
            )
            if self.best_fitness is None or fitness > self.best_fitness:
                self.best_fitness = fitness
                self.best_solution = best_solution

        kwargs = {
            "num_genes": num_genes,
            "num_generations": num_generations,
            "mutation_num_genes": self.mutation_num_genes,
            "sol_per_pop": self.sol_per_pop,
            "gene_space": gene_space,
            #'keep_elitism': 1,
            # num_genes=num_genes,
            "num_parents_mating": num_parents_mating,
            "fitness_func": self.fitness.get_func(),
            "on_generation": on_generation,
            "mutation_type": "random",
            "parallel_processing": self.parallel_processing,
            "save_solutions": True,
        }
        if initial_population is not None:
            kwargs["initial_population"] = initial_population
        kwargs.update(self.other_settings)
        self.ga_instance = pygad.GA(**kwargs)

        self.ga_instance.run()


def calculate(
    strategy, settings, source, name, interval, indicator, data_map, history, ws_url
):
    num_generations = 50
    sol_per_pop = 4
    mutation_num_genes = 1

    factory = GeneticIndicatorFactory()
    GeneticIndicator = factory.create(log=print)

    genetic_indicator = GeneticIndicator(indicator["id"])()

    gene_space = []
    for _, gene in genetic_indicator.genes.items():
        gene_space.append(gene.gene_space)

    initial_population = []
    for i in range(0, sol_per_pop):
        ip = []
        for _, gene in genetic_indicator.genes.items():
            if i >= len(gene.initial_population):
                ip.append(random.choice(gene.gene_space))
            else:
                ip.append(gene.initial_population[i])
        initial_population.append(ip)

    timeout = 10
    ws = AsyncWebsocketConnection(ws_url, timeout=timeout)

    if strategy == "oscillator":
        fitness = OscillatorFitness(
            settings,
            source,
            name,
            interval,
            genetic_indicator,
            indicator,
            data_map,
            history,
            ws,
        )
    else:
        ws.close()
        return None

    try:
        ga = GA(
            debug=True,
            log=logging.info,
            num_generations=num_generations,
            sol_per_pop=sol_per_pop,
            mutation_num_genes=mutation_num_genes,
            gene_space=gene_space,
            initial_population=initial_population,
            fitness=fitness,
        )

        ga.run()

    finally:
        ws.close()

    inputs = {}
    # ga.best_solution is only populated once a generation improved on the
    # initial None; the GA always runs at least one generation, so it is a
    # list by the time calculate() reads it.
    solution = cast("list[float | int | str]", ga.best_solution)
    for i, input in enumerate(genetic_indicator.inputs):
        inputs[input["name"]] = solution[i]

    return ga.best_fitness, inputs
