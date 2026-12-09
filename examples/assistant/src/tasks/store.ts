import { Context, Effect, Layer, Option, Schema, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";

import { Task, TaskNotFound } from "./Tasks.js";

type TaskList = readonly Task[];

const key = "tasks";

const make = Effect.gen(function* () {
  const store = KeyValueStore.toSchemaStore(
    yield* KeyValueStore.KeyValueStore,
    Schema.Array(Task)
  );

  const load = store
    .get(key)
    .pipe(Effect.map(Option.getOrElse((): TaskList => [])), Effect.orDie);

  const save = (tasks: TaskList) =>
    store.set(key, tasks).pipe(
      Effect.tap(() => Effect.log(`Saved ${tasks.length} tasks.`)),
      Effect.orDie
    );

  const lock = Semaphore.makeUnsafe(1);

  const change = Effect.fn("TaskStore.change")(function* (
    id: string,
    to: (task: Task) => Task
  ) {
    const tasks = yield* load;
    const task = tasks.find((each) => each.id === id);

    if (task === undefined) {
      return yield* new TaskNotFound({ id });
    }

    const changed = to(task);

    yield* save(tasks.map((each) => (each.id === id ? changed : each)));

    return changed;
  }, Semaphore.withPermit(lock));

  return TaskStore.of({
    list: (assignee) =>
      Effect.map(load, (tasks) =>
        assignee === undefined
          ? tasks
          : tasks.filter((task) => task.assignee === assignee)
      ),
    add: Effect.fn("TaskStore.add")(function* (addedBy, title, assignee) {
      const tasks = yield* load;

      const task = {
        id: `${tasks.length + 1}`,
        title,
        assignee,
        addedBy,
        notes: "",
        done: false,
      };

      yield* save([...tasks, task]);

      return task;
    }, Semaphore.withPermit(lock)),
    complete: (id) => change(id, (task) => ({ ...task, done: true })),
    annotate: (id, notes) => change(id, (task) => ({ ...task, notes })),
  });
});

export class TaskStore extends Context.Service<
  TaskStore,
  {
    readonly list: (assignee: string | undefined) => Effect.Effect<TaskList>;
    readonly add: (
      addedBy: string,
      title: string,
      assignee: string
    ) => Effect.Effect<Task>;
    readonly complete: (id: string) => Effect.Effect<Task, TaskNotFound>;
    readonly annotate: (
      id: string,
      notes: string
    ) => Effect.Effect<Task, TaskNotFound>;
  }
>()("assistant/TaskStore") {
  static readonly layer = Layer.effect(TaskStore, make);

  static readonly layerMemory = TaskStore.layer.pipe(
    Layer.provide(KeyValueStore.layerMemory)
  );
}
