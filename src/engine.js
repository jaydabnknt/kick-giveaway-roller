/* uno-engine (https://github.com/danguilherme/uno, commit 1961ac2) with its dependencies "shuffle" and "events",
   bundled with esbuild into one block that defines CC_ENGINE. The only change: Math.random was swapped for ccRand
   (crypto random numbers, defined in src/cards.js) when bundling:
     esbuild src/uno-engine.ts --bundle --format=iife --global-name=CC_ENGINE --platform=neutral
             --main-fields=main,module --target=es2022 --define:Math.random=ccRand --legal-comments=none

MIT License

Copyright (c) 2018 Guilherme Ventura

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
var CC_ENGINE = (() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // node_modules/shuffle/src/deck.js
  var require_deck = __commonJS({
    "node_modules/shuffle/src/deck.js"(exports, module) {
      module.exports = function(cards, random) {
        this.reset = function() {
          this.cards = cards.slice(0);
          this.length = this.cards.length;
        };
        this.shuffle = function() {
          fisherYates(this.cards);
        };
        this.reset();
        this.shuffle();
        this.deal = function(numberOfCards, arrayOfHands) {
          for (var i = 0; i < numberOfCards; i++) {
            for (var j = 0; j < arrayOfHands.length; j++) {
              if (!arrayOfHands[j] || !arrayOfHands[j].push) {
                throw new Error("Deck#deal | Undefined Hand");
              }
              arrayOfHands[j].push(this.cards.pop());
            }
          }
          this.length = this.cards.length;
        };
        this.draw = function(num) {
          if (!num || num <= 1) {
            this.length = this.cards.length - 1;
            return this.cards.pop();
          }
          var ret = [];
          for (var i = 0; i < num; i++)
            ret.push(this.cards.pop());
          this.length = this.cards.length;
          return ret;
        };
        this.drawFromBottomOfDeck = function(num) {
          if (!num || num < 1) {
            num = 1;
          }
          var ret = [];
          for (var i = 0; i < num; i++) {
            ret.push(this.cards.shift());
          }
          this.length = this.cards.length;
          if (ret.length === 1) {
            return ret[0];
          } else {
            return ret;
          }
        };
        this.drawRandom = function(num) {
          var _draw = function() {
            var index = Math.floor(random() * this.cards.length);
            var card = this.cards[index];
            this.cards.splice(index, 1);
            this.length = this.cards.length;
            return card;
          };
          if (!num || num <= 1) {
            return _draw.apply(this);
          } else {
            var cards2 = [];
            for (var i = 0; i < num; i++) {
              cards2.push(_draw.apply(this));
            }
            return cards2;
          }
        };
        this.putOnTopOfDeck = function(cards2) {
          if (!cards2 instanceof Array)
            this.cards.push(cards2);
          else
            for (var i = 0; i < cards2.length; i++)
              this.cards.push(cards2[i]);
          this.length = this.cards.length;
        };
        this.putOnBottomOfDeck = function(cards2) {
          if (!cards2 instanceof Array)
            this.cards.unshift(cards2);
          else
            for (var i = 0; i < cards2.length; i++)
              this.cards.unshift(cards2[i]);
          this.length = this.cards.length;
        };
        function fisherYates(arr) {
          var i = arr.length;
          if (i === 0)
            return false;
          while (--i) {
            var j = Math.floor(random() * (i + 1));
            var tempi = arr[i];
            var tempj = arr[j];
            arr[i] = tempj;
            arr[j] = tempi;
          }
        }
      };
    }
  });

  // node_modules/shuffle/src/playingCard.js
  var require_playingCard = __commonJS({
    "node_modules/shuffle/src/playingCard.js"(exports, module) {
      module.exports = function(suit, description, sort) {
        this.suit = suit;
        this.description = description;
        this.sort = sort;
        this.toString = function() {
          return this.description + " of " + this.suit + "s";
        };
        this.toShortDisplayString = function() {
          var suit2 = this.suit.substring(0, 1);
          var value;
          switch (this.sort) {
            case 11:
              value = "J";
              break;
            case 12:
              value = "Q";
              break;
            case 13:
              value = "K";
              break;
            case 14:
              value = "A";
              break;
            default:
              value = this.sort;
          }
          return value + suit2;
        };
      };
    }
  });

  // node_modules/shuffle/src/playingCardDeck.js
  var require_playingCardDeck = __commonJS({
    "node_modules/shuffle/src/playingCardDeck.js"(exports, module) {
      var playingCard = require_playingCard();
      module.exports = function() {
        this.cards = [
          new playingCard("Club", "Two", 2),
          new playingCard("Club", "Three", 3),
          new playingCard("Club", "Four", 4),
          new playingCard("Club", "Five", 5),
          new playingCard("Club", "Six", 6),
          new playingCard("Club", "Seven", 7),
          new playingCard("Club", "Eight", 8),
          new playingCard("Club", "Nine", 9),
          new playingCard("Club", "Ten", 10),
          new playingCard("Club", "Jack", 11),
          new playingCard("Club", "Queen", 12),
          new playingCard("Club", "King", 13),
          new playingCard("Club", "Ace", 14),
          new playingCard("Diamond", "Two", 2),
          new playingCard("Diamond", "Three", 3),
          new playingCard("Diamond", "Four", 4),
          new playingCard("Diamond", "Five", 5),
          new playingCard("Diamond", "Six", 6),
          new playingCard("Diamond", "Seven", 7),
          new playingCard("Diamond", "Eight", 8),
          new playingCard("Diamond", "Nine", 9),
          new playingCard("Diamond", "Ten", 10),
          new playingCard("Diamond", "Jack", 11),
          new playingCard("Diamond", "Queen", 12),
          new playingCard("Diamond", "King", 13),
          new playingCard("Diamond", "Ace", 14),
          new playingCard("Heart", "Two", 2),
          new playingCard("Heart", "Three", 3),
          new playingCard("Heart", "Four", 4),
          new playingCard("Heart", "Five", 5),
          new playingCard("Heart", "Six", 6),
          new playingCard("Heart", "Seven", 7),
          new playingCard("Heart", "Eight", 8),
          new playingCard("Heart", "Nine", 9),
          new playingCard("Heart", "Ten", 10),
          new playingCard("Heart", "Jack", 11),
          new playingCard("Heart", "Queen", 12),
          new playingCard("Heart", "King", 13),
          new playingCard("Heart", "Ace", 14),
          new playingCard("Spade", "Two", 2),
          new playingCard("Spade", "Three", 3),
          new playingCard("Spade", "Four", 4),
          new playingCard("Spade", "Five", 5),
          new playingCard("Spade", "Six", 6),
          new playingCard("Spade", "Seven", 7),
          new playingCard("Spade", "Eight", 8),
          new playingCard("Spade", "Nine", 9),
          new playingCard("Spade", "Ten", 10),
          new playingCard("Spade", "Jack", 11),
          new playingCard("Spade", "Queen", 12),
          new playingCard("Spade", "King", 13),
          new playingCard("Spade", "Ace", 14)
        ];
      };
    }
  });

  // node_modules/shuffle/src/index.js
  var require_src = __commonJS({
    "node_modules/shuffle/src/index.js"(exports, module) {
      var deck = require_deck();
      var playingCardDeck = require_playingCardDeck();
      var shuffle2 = module.exports = {};
      var defaultOptions = {
        deck: new playingCardDeck().cards,
        numberOfDecks: 1,
        random: function() {
          return ccRand();
        }
      };
      shuffle2.playingCards = function() {
        return new playingCardDeck().cards;
      };
      shuffle2.shuffle = function(options) {
        if (!options)
          options = defaultOptions;
        if (!options.deck) {
          options.deck = defaultOptions.deck;
        }
        if (options.numberOfDecks) {
          var oneDeck = options.deck;
          for (var i = 0; i < options.numberOfDecks - 1; i++) {
            options.deck = options.deck.concat(oneDeck);
          }
        }
        if (!options.random) {
          options.random = defaultOptions.random;
        }
        return new deck(options.deck, options.random);
      };
    }
  });

  // node_modules/events/events.js
  var require_events = __commonJS({
    "node_modules/events/events.js"(exports, module) {
      "use strict";
      var R = typeof Reflect === "object" ? Reflect : null;
      var ReflectApply = R && typeof R.apply === "function" ? R.apply : function ReflectApply2(target, receiver, args) {
        return Function.prototype.apply.call(target, receiver, args);
      };
      var ReflectOwnKeys;
      if (R && typeof R.ownKeys === "function") {
        ReflectOwnKeys = R.ownKeys;
      } else if (Object.getOwnPropertySymbols) {
        ReflectOwnKeys = function ReflectOwnKeys2(target) {
          return Object.getOwnPropertyNames(target).concat(Object.getOwnPropertySymbols(target));
        };
      } else {
        ReflectOwnKeys = function ReflectOwnKeys2(target) {
          return Object.getOwnPropertyNames(target);
        };
      }
      function ProcessEmitWarning(warning) {
        if (console && console.warn) console.warn(warning);
      }
      var NumberIsNaN = Number.isNaN || function NumberIsNaN2(value) {
        return value !== value;
      };
      function EventEmitter2() {
        EventEmitter2.init.call(this);
      }
      module.exports = EventEmitter2;
      module.exports.once = once;
      EventEmitter2.EventEmitter = EventEmitter2;
      EventEmitter2.prototype._events = void 0;
      EventEmitter2.prototype._eventsCount = 0;
      EventEmitter2.prototype._maxListeners = void 0;
      var defaultMaxListeners = 10;
      function checkListener(listener) {
        if (typeof listener !== "function") {
          throw new TypeError('The "listener" argument must be of type Function. Received type ' + typeof listener);
        }
      }
      Object.defineProperty(EventEmitter2, "defaultMaxListeners", {
        enumerable: true,
        get: function() {
          return defaultMaxListeners;
        },
        set: function(arg) {
          if (typeof arg !== "number" || arg < 0 || NumberIsNaN(arg)) {
            throw new RangeError('The value of "defaultMaxListeners" is out of range. It must be a non-negative number. Received ' + arg + ".");
          }
          defaultMaxListeners = arg;
        }
      });
      EventEmitter2.init = function() {
        if (this._events === void 0 || this._events === Object.getPrototypeOf(this)._events) {
          this._events = /* @__PURE__ */ Object.create(null);
          this._eventsCount = 0;
        }
        this._maxListeners = this._maxListeners || void 0;
      };
      EventEmitter2.prototype.setMaxListeners = function setMaxListeners(n) {
        if (typeof n !== "number" || n < 0 || NumberIsNaN(n)) {
          throw new RangeError('The value of "n" is out of range. It must be a non-negative number. Received ' + n + ".");
        }
        this._maxListeners = n;
        return this;
      };
      function _getMaxListeners(that) {
        if (that._maxListeners === void 0)
          return EventEmitter2.defaultMaxListeners;
        return that._maxListeners;
      }
      EventEmitter2.prototype.getMaxListeners = function getMaxListeners() {
        return _getMaxListeners(this);
      };
      EventEmitter2.prototype.emit = function emit(type) {
        var args = [];
        for (var i = 1; i < arguments.length; i++) args.push(arguments[i]);
        var doError = type === "error";
        var events = this._events;
        if (events !== void 0)
          doError = doError && events.error === void 0;
        else if (!doError)
          return false;
        if (doError) {
          var er;
          if (args.length > 0)
            er = args[0];
          if (er instanceof Error) {
            throw er;
          }
          var err = new Error("Unhandled error." + (er ? " (" + er.message + ")" : ""));
          err.context = er;
          throw err;
        }
        var handler = events[type];
        if (handler === void 0)
          return false;
        if (typeof handler === "function") {
          ReflectApply(handler, this, args);
        } else {
          var len = handler.length;
          var listeners = arrayClone(handler, len);
          for (var i = 0; i < len; ++i)
            ReflectApply(listeners[i], this, args);
        }
        return true;
      };
      function _addListener(target, type, listener, prepend) {
        var m;
        var events;
        var existing;
        checkListener(listener);
        events = target._events;
        if (events === void 0) {
          events = target._events = /* @__PURE__ */ Object.create(null);
          target._eventsCount = 0;
        } else {
          if (events.newListener !== void 0) {
            target.emit(
              "newListener",
              type,
              listener.listener ? listener.listener : listener
            );
            events = target._events;
          }
          existing = events[type];
        }
        if (existing === void 0) {
          existing = events[type] = listener;
          ++target._eventsCount;
        } else {
          if (typeof existing === "function") {
            existing = events[type] = prepend ? [listener, existing] : [existing, listener];
          } else if (prepend) {
            existing.unshift(listener);
          } else {
            existing.push(listener);
          }
          m = _getMaxListeners(target);
          if (m > 0 && existing.length > m && !existing.warned) {
            existing.warned = true;
            var w = new Error("Possible EventEmitter memory leak detected. " + existing.length + " " + String(type) + " listeners added. Use emitter.setMaxListeners() to increase limit");
            w.name = "MaxListenersExceededWarning";
            w.emitter = target;
            w.type = type;
            w.count = existing.length;
            ProcessEmitWarning(w);
          }
        }
        return target;
      }
      EventEmitter2.prototype.addListener = function addListener(type, listener) {
        return _addListener(this, type, listener, false);
      };
      EventEmitter2.prototype.on = EventEmitter2.prototype.addListener;
      EventEmitter2.prototype.prependListener = function prependListener(type, listener) {
        return _addListener(this, type, listener, true);
      };
      function onceWrapper() {
        if (!this.fired) {
          this.target.removeListener(this.type, this.wrapFn);
          this.fired = true;
          if (arguments.length === 0)
            return this.listener.call(this.target);
          return this.listener.apply(this.target, arguments);
        }
      }
      function _onceWrap(target, type, listener) {
        var state = { fired: false, wrapFn: void 0, target, type, listener };
        var wrapped = onceWrapper.bind(state);
        wrapped.listener = listener;
        state.wrapFn = wrapped;
        return wrapped;
      }
      EventEmitter2.prototype.once = function once2(type, listener) {
        checkListener(listener);
        this.on(type, _onceWrap(this, type, listener));
        return this;
      };
      EventEmitter2.prototype.prependOnceListener = function prependOnceListener(type, listener) {
        checkListener(listener);
        this.prependListener(type, _onceWrap(this, type, listener));
        return this;
      };
      EventEmitter2.prototype.removeListener = function removeListener(type, listener) {
        var list, events, position, i, originalListener;
        checkListener(listener);
        events = this._events;
        if (events === void 0)
          return this;
        list = events[type];
        if (list === void 0)
          return this;
        if (list === listener || list.listener === listener) {
          if (--this._eventsCount === 0)
            this._events = /* @__PURE__ */ Object.create(null);
          else {
            delete events[type];
            if (events.removeListener)
              this.emit("removeListener", type, list.listener || listener);
          }
        } else if (typeof list !== "function") {
          position = -1;
          for (i = list.length - 1; i >= 0; i--) {
            if (list[i] === listener || list[i].listener === listener) {
              originalListener = list[i].listener;
              position = i;
              break;
            }
          }
          if (position < 0)
            return this;
          if (position === 0)
            list.shift();
          else {
            spliceOne(list, position);
          }
          if (list.length === 1)
            events[type] = list[0];
          if (events.removeListener !== void 0)
            this.emit("removeListener", type, originalListener || listener);
        }
        return this;
      };
      EventEmitter2.prototype.off = EventEmitter2.prototype.removeListener;
      EventEmitter2.prototype.removeAllListeners = function removeAllListeners(type) {
        var listeners, events, i;
        events = this._events;
        if (events === void 0)
          return this;
        if (events.removeListener === void 0) {
          if (arguments.length === 0) {
            this._events = /* @__PURE__ */ Object.create(null);
            this._eventsCount = 0;
          } else if (events[type] !== void 0) {
            if (--this._eventsCount === 0)
              this._events = /* @__PURE__ */ Object.create(null);
            else
              delete events[type];
          }
          return this;
        }
        if (arguments.length === 0) {
          var keys = Object.keys(events);
          var key;
          for (i = 0; i < keys.length; ++i) {
            key = keys[i];
            if (key === "removeListener") continue;
            this.removeAllListeners(key);
          }
          this.removeAllListeners("removeListener");
          this._events = /* @__PURE__ */ Object.create(null);
          this._eventsCount = 0;
          return this;
        }
        listeners = events[type];
        if (typeof listeners === "function") {
          this.removeListener(type, listeners);
        } else if (listeners !== void 0) {
          for (i = listeners.length - 1; i >= 0; i--) {
            this.removeListener(type, listeners[i]);
          }
        }
        return this;
      };
      function _listeners(target, type, unwrap) {
        var events = target._events;
        if (events === void 0)
          return [];
        var evlistener = events[type];
        if (evlistener === void 0)
          return [];
        if (typeof evlistener === "function")
          return unwrap ? [evlistener.listener || evlistener] : [evlistener];
        return unwrap ? unwrapListeners(evlistener) : arrayClone(evlistener, evlistener.length);
      }
      EventEmitter2.prototype.listeners = function listeners(type) {
        return _listeners(this, type, true);
      };
      EventEmitter2.prototype.rawListeners = function rawListeners(type) {
        return _listeners(this, type, false);
      };
      EventEmitter2.listenerCount = function(emitter, type) {
        if (typeof emitter.listenerCount === "function") {
          return emitter.listenerCount(type);
        } else {
          return listenerCount.call(emitter, type);
        }
      };
      EventEmitter2.prototype.listenerCount = listenerCount;
      function listenerCount(type) {
        var events = this._events;
        if (events !== void 0) {
          var evlistener = events[type];
          if (typeof evlistener === "function") {
            return 1;
          } else if (evlistener !== void 0) {
            return evlistener.length;
          }
        }
        return 0;
      }
      EventEmitter2.prototype.eventNames = function eventNames() {
        return this._eventsCount > 0 ? ReflectOwnKeys(this._events) : [];
      };
      function arrayClone(arr, n) {
        var copy = new Array(n);
        for (var i = 0; i < n; ++i)
          copy[i] = arr[i];
        return copy;
      }
      function spliceOne(list, index) {
        for (; index + 1 < list.length; index++)
          list[index] = list[index + 1];
        list.pop();
      }
      function unwrapListeners(arr) {
        var ret = new Array(arr.length);
        for (var i = 0; i < ret.length; ++i) {
          ret[i] = arr[i].listener || arr[i];
        }
        return ret;
      }
      function once(emitter, name) {
        return new Promise(function(resolve, reject) {
          function errorListener(err) {
            emitter.removeListener(name, resolver);
            reject(err);
          }
          function resolver() {
            if (typeof emitter.removeListener === "function") {
              emitter.removeListener("error", errorListener);
            }
            resolve([].slice.call(arguments));
          }
          ;
          eventTargetAgnosticAddListener(emitter, name, resolver, { once: true });
          if (name !== "error") {
            addErrorHandlerIfEventEmitter(emitter, errorListener, { once: true });
          }
        });
      }
      function addErrorHandlerIfEventEmitter(emitter, handler, flags) {
        if (typeof emitter.on === "function") {
          eventTargetAgnosticAddListener(emitter, "error", handler, flags);
        }
      }
      function eventTargetAgnosticAddListener(emitter, name, listener, flags) {
        if (typeof emitter.on === "function") {
          if (flags.once) {
            emitter.once(name, listener);
          } else {
            emitter.on(name, listener);
          }
        } else if (typeof emitter.addEventListener === "function") {
          emitter.addEventListener(name, function wrapListener(arg) {
            if (flags.once) {
              emitter.removeEventListener(name, wrapListener);
            }
            listener(arg);
          });
        } else {
          throw new TypeError('The "emitter" argument must be of type EventEmitter. Received type ' + typeof emitter);
        }
      }
    }
  });

  // ../src/src/uno-engine.ts
  var uno_engine_exports = {};
  __export(uno_engine_exports, {
    BeforeCardPlayEvent: () => BeforeCardPlayEvent,
    BeforeDrawEvent: () => BeforeDrawEvent,
    BeforePassEvent: () => BeforePassEvent,
    Card: () => Card,
    CardPlayEvent: () => CardPlayEvent,
    Color: () => Color,
    CumulativeDrawFour: () => cumulative_draw_four_default,
    CumulativeDrawTwo: () => cumulative_draw_two_default,
    DrawEvent: () => DrawEvent,
    Game: () => Game,
    GameDirection: () => GameDirection,
    GameEndEvent: () => GameEndEvent,
    JumpIn: () => jump_in_default,
    NextPlayerEvent: () => NextPlayerEvent,
    Player: () => Player,
    Value: () => Value,
    colors: () => colors,
    isValidColor: () => isValidColor,
    isValidValue: () => isValidValue,
    isWild: () => isWild,
    values: () => values
  });

  // ../src/src/card/colors.ts
  var Color = /* @__PURE__ */ ((Color3) => {
    Color3[Color3["RED"] = 1] = "RED";
    Color3[Color3["BLUE"] = 2] = "BLUE";
    Color3[Color3["GREEN"] = 3] = "GREEN";
    Color3[Color3["YELLOW"] = 4] = "YELLOW";
    return Color3;
  })(Color || {});
  var colors = [1 /* RED */, 2 /* BLUE */, 3 /* GREEN */, 4 /* YELLOW */];
  function isValidColor(color) {
    return colors.indexOf(color) !== -1;
  }

  // ../src/src/card/values.ts
  var Value = /* @__PURE__ */ ((Value2) => {
    Value2[Value2["ZERO"] = 0] = "ZERO";
    Value2[Value2["ONE"] = 1] = "ONE";
    Value2[Value2["TWO"] = 2] = "TWO";
    Value2[Value2["THREE"] = 3] = "THREE";
    Value2[Value2["FOUR"] = 4] = "FOUR";
    Value2[Value2["FIVE"] = 5] = "FIVE";
    Value2[Value2["SIX"] = 6] = "SIX";
    Value2[Value2["SEVEN"] = 7] = "SEVEN";
    Value2[Value2["EIGHT"] = 8] = "EIGHT";
    Value2[Value2["NINE"] = 9] = "NINE";
    Value2[Value2["DRAW_TWO"] = 10] = "DRAW_TWO";
    Value2[Value2["REVERSE"] = 11] = "REVERSE";
    Value2[Value2["SKIP"] = 12] = "SKIP";
    Value2[Value2["WILD"] = 13] = "WILD";
    Value2[Value2["WILD_DRAW_FOUR"] = 14] = "WILD_DRAW_FOUR";
    return Value2;
  })(Value || {});
  var values = [
    0 /* ZERO */,
    1 /* ONE */,
    2 /* TWO */,
    3 /* THREE */,
    4 /* FOUR */,
    5 /* FIVE */,
    6 /* SIX */,
    7 /* SEVEN */,
    8 /* EIGHT */,
    9 /* NINE */,
    10 /* DRAW_TWO */,
    11 /* REVERSE */,
    12 /* SKIP */,
    13 /* WILD */,
    14 /* WILD_DRAW_FOUR */
  ];
  function isWild(value) {
    return value === 13 /* WILD */ || value === 14 /* WILD_DRAW_FOUR */;
  }
  function isValidValue(value) {
    return values.indexOf(value) !== -1;
  }

  // ../src/src/card/card.ts
  var Card = class {
    constructor(value, color) {
      if (!isWild(value) && color === void 0) {
        throw Error("Only wild cards can be initialized with no color");
      }
      this.value = value;
      this.color = color;
    }
    get value() {
      return this._value;
    }
    set value(value) {
      if (this._value !== void 0 && !this.isWildCard())
        throw new Error("Card values cannot be changed.");
      else if (!isValidValue(value))
        throw new Error("The value must be a value from Value enum.");
      this._value = value;
    }
    /**
     * Index of the card color (from 0 to 3).
     *
     * WILD and WILD DRAW FOUR will not have this property set at start,
     * leaving it `undefined` until user sets it.
     */
    get color() {
      return this._color;
    }
    /**
     * @throws if trying to change the color of a non-wild card.
     * @throws if trying to set this to an unexistent color.
     */
    set color(color) {
      if (this._color !== void 0 && !this.isWildCard())
        throw new Error("Only wild cards can have theirs colors changed.");
      else if (color !== void 0 && !isValidColor(color))
        throw new Error("The color must be a value from Color enum.");
      this._color = color;
    }
    isWildCard() {
      return isWild(this.value);
    }
    isSpecialCard() {
      return this.isWildCard() || this.value === 10 /* DRAW_TWO */ || this.value === 11 /* REVERSE */ || this.value === 12 /* SKIP */;
    }
    /**
     * Checks if this card instance may be played upon
     * the given card.
     *
     * @example
     *
     * const blueZero = new Card(CardValue.ZERO, CardColor.BLUE);
     * const wild = new Card(CardValue.WILD);
     * const redSkip = new Card(CardValue.SKIP, CardColor.RED);
     * blueZero.matches(redSkip);
     * //> false
     * blueZero.matches(new Card(CardValue.ZERO, CardColor.YELLOW));
     * //> true
     * wild.matches(redSkip);
     * //> true
     *
     * @throws If any of the cards don't have their colors set.
     *
     * @param other The card to be compared with
     */
    matches(other) {
      if (this.isWildCard()) return true;
      else if (this.color === void 0 || other.color === void 0)
        throw new Error(
          "Both cards must have theirs colors set before comparing"
        );
      return other.value === this.value || other.color === this.color;
    }
    get score() {
      switch (this.value) {
        case 10 /* DRAW_TWO */:
        case 12 /* SKIP */:
        case 11 /* REVERSE */:
          return 20;
        case 13 /* WILD */:
        case 14 /* WILD_DRAW_FOUR */:
          return 50;
        default:
          return this.value;
      }
    }
    /**
     * Check if the card exactly equals with the provided values.
     *
     * If `color` is not specified, only `value` is checked.
     *
     * @param value Value to check against
     * @param color Color to check against
     */
    is(value, color) {
      let matches = this.value === value;
      if (!!color) matches = matches && this.color === color;
      return matches;
    }
    toString() {
      return `${Color[this.color] || "NO_COLOR"} ${Value[this.value]}`;
    }
  };

  // ../src/src/events/event.ts
  var defaults = {
    isCancelable: true
  };
  var Event = class {
    get type() {
      return this._type;
    }
    get isCancelable() {
      return this._isCancelable;
    }
    get canceled() {
      return this._canceled;
    }
    constructor(type, options) {
      if (!type) throw new Error("Event type is mandatory");
      options = Object.assign({}, defaults, options);
      if (typeof options.isCancelable === "undefined")
        options.isCancelable = true;
      this._type = type;
      this._isCancelable = options.isCancelable;
      this._canceled = false;
    }
    preventDefault() {
      if (this.isCancelable) this._canceled = true;
    }
  };

  // ../src/src/events/game-events.ts
  var BeforeDrawEvent = class extends Event {
    /**
     * @param {Player} player   The player will draw
     * @param {number} quantity The quantity of cards will be drawn
     */
    constructor(player, quantity) {
      super("beforedraw");
      this.player = player;
      this.quantity = quantity;
    }
  };
  var DrawEvent = class extends Event {
    /**
     * @param {Player} player The player that has drawn
     * @param {Card[]} cards The cards that were drawn
     */
    constructor(player, cards) {
      super("draw");
      this.player = player;
      this.cards = cards;
    }
  };
  var BeforePassEvent = class extends Event {
    /**
     * @param {Player} player The player that will pass
     */
    constructor(player) {
      super("beforepass");
      this.player = player;
    }
  };
  var BeforeCardPlayEvent = class extends Event {
    /**
     * @param {Card} card The card that will be played
     * @param {Player} player The player that will play
     */
    constructor(card, player) {
      super("beforecardplay");
      this.card = card;
      this.player = player;
    }
  };
  var CardPlayEvent = class extends Event {
    /**
     * @param {Card} card The card that was played
     * @param {Player} player The player that played
     */
    constructor(card, player) {
      super("cardplay");
      this.card = card;
      this.player = player;
    }
  };
  var NextPlayerEvent = class extends Event {
    /**
     * @param {Player} player The new player
     */
    constructor(player) {
      super("nextplayer");
      this.player = player;
    }
  };
  var GameEndEvent = class extends Event {
    /**
     * @param {Player} winner The big winner
     * @param {number} score Player's final score
     */
    constructor(winner, score) {
      super("end", {
        isCancelable: false
      });
      this.winner = winner;
      this.score = score;
    }
  };

  // ../src/src/deck.ts
  var import_shuffle = __toESM(require_src());
  function createUnoDeck() {
    const deck = [];
    const createCards = (qty, value, color) => {
      const cards = [];
      for (let i = 0; i < qty; i++) cards.push(new Card(value, color));
      return cards;
    };
    colors.forEach((color) => {
      deck.push.apply(deck, createCards(1, 0 /* ZERO */, color));
      for (let n = 1 /* ONE */; n <= 9 /* NINE */; n++) {
        deck.push.apply(deck, createCards(2, n, color));
      }
      deck.push.apply(deck, createCards(2, 10 /* DRAW_TWO */, color));
      deck.push.apply(deck, createCards(2, 12 /* SKIP */, color));
      deck.push.apply(deck, createCards(2, 11 /* REVERSE */, color));
    });
    deck.push.apply(deck, createCards(4, 13 /* WILD */));
    deck.push.apply(deck, createCards(4, 14 /* WILD_DRAW_FOUR */));
    return deck;
  }
  var Deck = class {
    constructor() {
      this.shuffle = (0, import_shuffle.shuffle)({ deck: createUnoDeck() });
    }
    get cards() {
      return this.shuffle.cards;
    }
    get length() {
      return this.shuffle.length;
    }
    /**
     * Takes `num` cards (1 by default) from the top of the pile, or as many
     * as are left when there are fewer.
     */
    draw(num) {
      num = Math.min(num === void 0 ? 1 : num, this.length);
      if (num <= 0) return [];
      const drawn = this.shuffle.draw(num);
      return Array.isArray(drawn) ? drawn : [drawn];
    }
    /**
     * Puts the given cards into the pile and shuffles it.
     */
    add(cards) {
      this.shuffle.putOnBottomOfDeck(cards);
      this.shuffle.shuffle();
    }
  };

  // ../src/src/events/cancelable-emitter.ts
  var import_events = __toESM(require_events());
  function createProxyListener(originalListener, context) {
    return function(event) {
      const returnValue = originalListener.call(context, event);
      const shouldContinue = returnValue !== false;
      if (!shouldContinue) event.preventDefault();
      return !event.canceled;
    };
  }
  var CancelableEventEmitter = class extends import_events.EventEmitter {
    on(eventName, listener) {
      return super.on(eventName, createProxyListener(listener, this));
    }
    emit(type, data) {
      throw new Error("Event dispatching must be done via #dispatchEvent");
    }
    /**
     * @param {Event} event
     */
    dispatchEvent(event) {
      return this.listeners(event.type).every(
        (handler) => handler(event)
      );
    }
  };

  // ../src/src/game-directions.ts
  var GameDirection = /* @__PURE__ */ ((GameDirection2) => {
    GameDirection2[GameDirection2["CLOCKWISE"] = 1] = "CLOCKWISE";
    GameDirection2[GameDirection2["COUNTER_CLOCKWISE"] = 2] = "COUNTER_CLOCKWISE";
    return GameDirection2;
  })(GameDirection || {});

  // ../src/src/player.ts
  var Player = class {
    constructor(name) {
      this.hand = [];
      name = !!name ? name.trim() : name;
      if (!name) throw new Error("Player must have a name");
      this.name = name;
    }
    getCardByValue(value) {
      if (!value) return void 0;
      return this.hand.find((c) => c.value === value);
    }
    hasCard(card) {
      return this.findCardIndex(card) !== -1;
    }
    /**
     * Removes the given card from the hand: the same instance if the hand holds it,
     * else a card with the same value and color (any wild card of the same value).
     *
     * @returns the removed card.
     */
    removeCard(card) {
      const i = this.findCardIndex(card);
      if (i === -1) return void 0;
      return this.hand.splice(i, 1)[0];
    }
    findCardIndex(card) {
      if (!card) return -1;
      const same = this.hand.indexOf(card);
      if (same !== -1) return same;
      return this.hand.findIndex(
        (c) => c.value === card.value && (c.color === card.color || c.isWildCard() && c.color === void 0)
      );
    }
    valueOf() {
      return this.name;
    }
    toString() {
      return this.name;
    }
  };

  // ../src/src/game.ts
  var CARDS_PER_PLAYER = 7;
  var Game = class extends CancelableEventEmitter {
    constructor(playerNames, houseRules = []) {
      super();
      this._players = [];
      this._discardPile = [];
      // control vars
      /**
       * The player have draw in his turn?
       */
      this.drawn = false;
      /**
       * Who yelled uno?
       *
       * key: player name
       * value: true/false
       */
      this.yellers = {};
      /**
       * Draw cards that stack (see the CumulativeDrawTwo and CumulativeDrawFour house rules).
       */
      this.stackable = [];
      /**
       * Cards the current player must draw unless they stack another card of `stackValue`.
       */
      this._cardsToDraw = 0;
      /** See the JumpIn house rule. */
      this.jumpInAllowed = false;
      this._players = this.fixPlayers(playerNames);
      houseRules.forEach((rule) => rule.setup(this));
      this.newGame();
    }
    newGame() {
      this.drawPile = new Deck();
      this.direction = 1 /* CLOCKWISE */;
      this._discardPile = [];
      this.yellers = {};
      this.drawn = false;
      this._cardsToDraw = 0;
      this.stackValue = void 0;
      this._winner = void 0;
      this._players.forEach(
        (p) => p.hand = this.drawPile.draw(CARDS_PER_PLAYER)
      );
      let first;
      do {
        first = this.drawPile.draw()[0];
        this._discardPile.push(first);
      } while (first.isSpecialCard());
      this._currentPlayer = this._players[getRandomInt(0, this._players.length - 1)];
    }
    getPlayer(name) {
      const player = this._players[this.getPlayerIndex(name)];
      if (!player) return void 0;
      return player;
    }
    get currentPlayer() {
      return this._currentPlayer;
    }
    set currentPlayer(player) {
      player = this.getPlayer(player.name);
      if (!player) throw new Error("The given player does not exist");
      this._currentPlayer = player;
    }
    get nextPlayer() {
      return this.getNextPlayer();
    }
    get discardedCard() {
      return this._discardPile[this._discardPile.length - 1];
    }
    set discardedCard(card) {
      if (!card) return;
      if (card.color === void 0 || card.color === null)
        throw new Error("Discarded cards cannot have theirs colors as null");
      this._discardPile.push(card);
    }
    /**
     * Cards in the discard pile, the top card last.
     */
    get discardPile() {
      return this._discardPile.slice();
    }
    /**
     * Cards the current player must draw because of stacked draw cards
     * (only with a cumulative house rule; 0 otherwise).
     */
    get cardsToDraw() {
      return this._cardsToDraw;
    }
    /**
     * Whether the current player has already drawn in this turn.
     */
    get hasDrawn() {
      return this.drawn;
    }
    /**
     * Whether the given player has yelled UNO! and still holds the card(s) it was yelled for.
     */
    hasYelledUno(player) {
      const name = typeof player === "string" ? player : player.name;
      return !!this.yellers[name];
    }
    /**
     * The player who emptied their hand, once the game is over.
     */
    get winner() {
      return this._winner;
    }
    get isOver() {
      return this._winner !== void 0;
    }
    /**
     * Lets a player play a card identical to the top of the discard pile out of turn.
     *
     * @internal used by the JumpIn house rule.
     */
    enableJumpIn() {
      this.jumpInAllowed = true;
    }
    /**
     * `player` plays `card` out of turn because it is identical (same value and color) to the
     * top of the discard pile. Play continues from `player`, skipping everyone in between.
     * Only with the JumpIn house rule; wild cards cannot jump in.
     *
     * @fires `beforecardplay`
     * @fires `cardplay`
     * @fires `nextplayer`
     * @fires `end`
     */
    jumpIn(player, card) {
      this.assertNotOver();
      if (!this.jumpInAllowed) throw new Error("Jumping in is not allowed in this game");
      player = this.getPlayer(player.name);
      if (!player) throw new Error("The given player does not exist");
      const top = this.discardedCard;
      if (!card || card.isWildCard() || card.value !== top.value || card.color !== top.color)
        throw new Error(`Only a card identical to ${top} can jump in`);
      if (!player.hasCard(card)) throw new Error(`${player} does not have card ${card} at hand`);
      this._currentPlayer = player;
      this.drawn = false;
      this.play(card);
    }
    /**
     * Lets cards of `value` (DRAW TWO or WILD DRAW FOUR) stack on each other.
     *
     * @internal used by the cumulative house rules.
     */
    enableStacking(value) {
      if (!this.stackable.includes(value)) this.stackable.push(value);
    }
    get players() {
      return this._players;
    }
    get deck() {
      return this.drawPile;
    }
    get playingDirection() {
      return this.direction;
    }
    set playingDirection(dir) {
      if (dir !== 1 /* CLOCKWISE */ && dir != 2 /* COUNTER_CLOCKWISE */)
        throw new Error("Invalid direction");
      if (dir !== this.direction) this.reverseGame();
    }
    /**
     * @fires `beforedraw`
     * @fires `draw`
     */
    draw(player, qty, { silent } = { silent: false }) {
      this.assertNotOver();
      player = player || this._currentPlayer;
      const isCurrent = player.name === this._currentPlayer.name;
      const paysStack = isCurrent && this._cardsToDraw > 0;
      if (isCurrent && this.drawn && !paysStack)
        throw new Error(`${player} has already drawn in this turn`);
      qty = paysStack ? this._cardsToDraw : qty || 1;
      if (!silent && !this.dispatchEvent(new BeforeDrawEvent(player, qty)))
        return;
      const drawnCards = this.privateDraw(player, qty);
      if (paysStack) {
        this._cardsToDraw = 0;
        this.stackValue = void 0;
      }
      if (isCurrent) this.drawn = true;
      if (!silent && !this.dispatchEvent(new DrawEvent(player, drawnCards)))
        return;
      if (paysStack) this.goToNextPlayer();
    }
    /**
     * @fires `beforepass`
     * @fires `nextplayer`
     */
    pass() {
      this.assertNotOver();
      if (this._cardsToDraw > 0)
        throw new Error(
          `${this._currentPlayer} must draw ${this._cardsToDraw} cards before passing`
        );
      if (!this.drawn)
        throw new Error(
          `${this._currentPlayer} must draw at least one card before passing`
        );
      if (!this.dispatchEvent(new BeforePassEvent(this._currentPlayer))) return;
      this.goToNextPlayer();
    }
    /**
     * @fires `beforecardplay`
     * @fires `cardplay`
     * @fires `nextplayer`
     * @fires `end`
     */
    play(card, { silent } = { silent: false }) {
      this.assertNotOver();
      const currentPlayer = this._currentPlayer;
      if (!card) return;
      if (!currentPlayer.hasCard(card))
        throw new Error(`${currentPlayer} does not have card ${card} at hand`);
      if (!silent && !this.dispatchEvent(new BeforeCardPlayEvent(card, this._currentPlayer)))
        return;
      if (card.color == void 0)
        throw new Error("Card must have its color set before playing");
      if (this._cardsToDraw > 0 && !card.is(this.stackValue))
        throw new Error(
          `${currentPlayer} must draw ${this._cardsToDraw} cards or stack a ${Value[this.stackValue]}`
        );
      if (!card.matches(this.discardedCard))
        throw new Error(
          `${this.discardedCard}, from discard pile, does not match ${card}`
        );
      const played = currentPlayer.removeCard(card);
      this._discardPile.push(played);
      if (!silent && !this.dispatchEvent(new CardPlayEvent(card, this._currentPlayer)))
        return;
      if (currentPlayer.hand.length == 0) {
        const score = this.calculateScore();
        this._winner = currentPlayer;
        this.dispatchEvent(new GameEndEvent(this._currentPlayer, score));
        return;
      }
      switch (played.value) {
        case 14 /* WILD_DRAW_FOUR */:
        case 10 /* DRAW_TWO */: {
          const amount = played.value === 10 /* DRAW_TWO */ ? 2 : 4;
          if (this.stackable.includes(played.value)) {
            this._cardsToDraw += amount;
            this.stackValue = played.value;
            break;
          }
          this.privateDraw(this.getNextPlayer(), amount);
          this.goToNextPlayer(true);
          break;
        }
        case 12 /* SKIP */:
          this.goToNextPlayer(true);
          break;
        case 11 /* REVERSE */:
          this.reverseGame();
          if (this._players.length == 2)
            this.goToNextPlayer(true);
          break;
      }
      this.goToNextPlayer();
    }
    /**
     * Yell UNO!
     *
     * @param yellingPlayer
     * Who is yelling UNO!
     * If no player is given, {@link Game.currentPlayer} is used for this value.
     *
     * @returns
     * The players that need to draw because they did not yell Uno while having 1 card.
     */
    uno(yellingPlayer) {
      this.assertNotOver();
      yellingPlayer = yellingPlayer || this._currentPlayer;
      let drawingPlayers;
      if (yellingPlayer.hand.length <= 2 && !this.yellers[yellingPlayer.name]) {
        this.yellers[yellingPlayer.name] = true;
        return [];
      } else {
        drawingPlayers = this._players.filter(
          (p) => p.hand.length == 1 && !this.yellers[p.name]
        );
        if (drawingPlayers.length == 0) {
          drawingPlayers = [yellingPlayer];
        }
      }
      drawingPlayers.forEach((p) => this.privateDraw(p, 2));
      return drawingPlayers;
    }
    /**
     * `accuser` says `accused` has one card and did not yell UNO!
     *
     * If that is true, `accused` draws 2 cards; otherwise the accusation is false
     * and `accuser` draws 2 cards.
     *
     * @returns the player who drew.
     */
    catchUno(accuser, accused) {
      this.assertNotOver();
      accuser = this.getPlayer(accuser.name);
      accused = this.getPlayer(accused.name);
      if (!accuser || !accused) throw new Error("The given player does not exist");
      if (accuser === accused) throw new Error("A player cannot catch themselves");
      const caught = accused.hand.length === 1 && !this.yellers[accused.name];
      const drawing = caught ? accused : accuser;
      this.privateDraw(drawing, 2);
      return drawing;
    }
    fixPlayers(playerNames) {
      if (!playerNames || !playerNames.length || playerNames.length < 2 || playerNames.length > 10)
        throw new Error("There must be 2 to 10 players in the game");
      else if (findDuplicates(playerNames).length)
        throw new Error("Player names must be different");
      return playerNames.map((player) => {
        return new Player(player);
      });
    }
    getNextPlayer() {
      let idx = this.getPlayerIndex(this._currentPlayer);
      if (++idx == this._players.length) idx = 0;
      return this._players[idx];
    }
    getPlayerIndex(playerName) {
      if (typeof playerName !== "string") playerName = playerName.name;
      return this._players.map((p) => p.name).indexOf(playerName);
    }
    /**
     * Set current player to the next in the line,
     * with no validations, reseting all per-turn controllers
     * (`draw`, ...)
     *
     * @fires `nextplayer`
     */
    goToNextPlayer(silent) {
      this.drawn = false;
      this._currentPlayer = this.getNextPlayer();
      if (!silent) this.dispatchEvent(new NextPlayerEvent(this._currentPlayer));
    }
    reverseGame() {
      this._players.reverse();
      this.direction = this.direction == 1 /* CLOCKWISE */ ? 2 /* COUNTER_CLOCKWISE */ : 1 /* CLOCKWISE */;
    }
    /**
     * Add the given amount of cards to the given player's hand
     * from the draw pile.
     *
     * @param player the player to deliver the cards
     * @param amount the amount that must be drawn
     * @returns the drawn cards
     */
    privateDraw(player, amount) {
      if (!player) throw new Error("Player is mandatory");
      if (this.drawPile.length < amount) this.reshuffleDiscardPile();
      const cards = this.drawPile.draw(Math.min(amount, this.drawPile.length));
      player.hand = player.hand.concat(cards);
      this.yellers[player.name] = false;
      return cards;
    }
    /**
     * Moves every card of the discard pile but the top one back into the
     * draw pile, shuffled. Wild cards lose the color they were played as.
     */
    reshuffleDiscardPile() {
      const top = this._discardPile.pop();
      const cards = this._discardPile;
      cards.forEach((c) => {
        if (c.isWildCard()) c.color = void 0;
      });
      this.drawPile.add(cards);
      this._discardPile = top ? [top] : [];
    }
    assertNotOver() {
      if (this.isOver) throw new Error(`The game is over: ${this._winner} won`);
    }
    calculateScore() {
      return this._players.map((player) => player.hand).reduce((amount, cards) => {
        amount += cards.reduce((s, c) => s += c.score, 0);
        return amount;
      }, 0);
    }
  };
  function getRandomInt(min, max) {
    return Math.floor(ccRand() * (max - min + 1)) + min;
  }
  function findDuplicates(array) {
    const uniq = array.map((name, idx) => {
      return { count: 1, name };
    }).reduce((a, b) => {
      a[b.name] = (a[b.name] || 0) + b.count;
      return a;
    }, {});
    const duplicates = Object.keys(uniq).filter((a) => uniq[a] > 1);
    return duplicates;
  }

  // ../src/src/house-rules/cumulative-draw-two.ts
  var cumulative_draw_two_default = {
    setup(game) {
      game.enableStacking(10 /* DRAW_TWO */);
    }
  };

  // ../src/src/house-rules/cumulative-draw-four.ts
  var cumulative_draw_four_default = {
    setup(game) {
      game.enableStacking(14 /* WILD_DRAW_FOUR */);
    }
  };

  // ../src/src/house-rules/jump-in.ts
  var jump_in_default = {
    setup(game) {
      game.enableJumpIn();
    }
  };
  return __toCommonJS(uno_engine_exports);
})();
