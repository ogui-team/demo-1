/** Bundles the agent into one self-starting IIFE the ignition can inject. */
const path = require('path');

module.exports = {
  mode: 'development',
  target: 'web',
  devtool: false,
  entry: path.resolve(__dirname, 'src/index.ts'),
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'agent.js',
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        use: {
          loader: 'ts-loader',
          options: {
            transpileOnly: true,
            configFile: path.resolve(__dirname, 'tsconfig.json'),
          },
        },
      },
    ],
  },
  resolve: { extensions: ['.ts', '.js'] },
};