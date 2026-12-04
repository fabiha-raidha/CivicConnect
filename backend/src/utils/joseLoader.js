function createJoseLoader(importJose = () => import('jose')) {
  let joseModulePromise;

  return function loadJose() {
    if (!joseModulePromise) {
      joseModulePromise = Promise.resolve()
        .then(() => importJose())
        .catch((err) => {
          joseModulePromise = null;
          throw err;
        });
    }

    return joseModulePromise;
  };
}

module.exports = createJoseLoader;
