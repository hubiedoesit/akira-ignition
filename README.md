# AKIRA: IGNITION

A three.js motorbike game and build reel. The bike, bus and city are written as code. Riders and traffic are generated meshes.

Play: https://hubiedoesit.github.io/akira-ignition/

## Run locally

Any static file server works. There is no build step.

```
python3 -m http.server 8000
# open http://localhost:8000
```

## Files

```
index.html   page shell and styles
app.js       three.js r187 bundle and the bike
fx.js        game, city, HUD, audio
reel.js      build reel and the MP4 exporter
cars.js      traffic meshes
props.js     city props and textures
hero.js      race coupe for the reel (loads when the reel starts)
hero2.js     sports prototype for the reel (loads when the reel starts)
rider.js     Hubie, puffer jacket
rider2.js    Hubie, tank top
rider3.js    Rin
.nojekyll    tells GitHub Pages to serve the files as they are
```
