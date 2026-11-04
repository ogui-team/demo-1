#!/bin/sh
set -eu

config_file=/mosquitto/data/dynamic-security.json

if [ ! -s "$config_file" ]; then
  mosquitto_ctrl dynsec init "$config_file" "$MQTT_ADMIN_USERNAME" "$MQTT_ADMIN_PASSWORD"
fi

exec mosquitto -c /mosquitto/config/mosquitto.conf
