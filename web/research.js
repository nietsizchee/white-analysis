const Research = {
  "pairs": [
    "BTCUSDT",
    "ETHUSDT",
    "BNBUSDT",
    "LTCUSDT"
  ],
  "folds": [
    {
      "month": "2022-06",
      "selected": "candles",
      "train": [
        [
          "hourly",
          98.90089244,
          8
        ],
        [
          "current",
          99.22179903,
          3
        ],
        [
          "short",
          99.22179903,
          3
        ],
        [
          "daily",
          99.51108951,
          1
        ],
        [
          "vwap",
          99.22179903,
          3
        ],
        [
          "bands",
          99.22179903,
          3
        ],
        [
          "breakout",
          99.22179903,
          3
        ],
        [
          "candles",
          99.61353569,
          3
        ],
        [
          "fib",
          99.61353569,
          3
        ],
        [
          "doubleBottom",
          99.51108951,
          1
        ]
      ],
      "test": {
        "hourly": {
          "benchmark": 93.64239774,
          "gain": 1.56125816,
          "loss": 5.29486759,
          "volatility": 0.00124928,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 96.26639057,
          "drawdown": 0.04938287,
          "realized": -3.73360943,
          "buys": 15,
          "sells": 15,
          "wins": 2,
          "fees": 0.54086726,
          "open": 0
        },
        "current": {
          "benchmark": 93.64239774,
          "gain": 0.31578875,
          "loss": 3.50006272,
          "volatility": 0.00112096,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 96.81572603,
          "drawdown": 0.0335464,
          "realized": -3.18427397,
          "buys": 11,
          "sells": 11,
          "wins": 1,
          "fees": 0.4191749,
          "open": 0
        },
        "short": {
          "benchmark": 93.64239774,
          "gain": 0.31578875,
          "loss": 3.96891758,
          "volatility": 0.00109593,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 96.34687118,
          "drawdown": 0.0382267,
          "realized": -3.65312882,
          "buys": 11,
          "sells": 11,
          "wins": 1,
          "fees": 0.41870558,
          "open": 0
        },
        "daily": {
          "benchmark": 93.64239774,
          "gain": 0.31578875,
          "loss": 0,
          "volatility": 0.00036297,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 100.31578875,
          "drawdown": 0.00356126,
          "realized": 0.31578875,
          "buys": 1,
          "sells": 1,
          "wins": 1,
          "fees": 0.04035614,
          "open": 0
        },
        "vwap": {
          "benchmark": 93.64239774,
          "gain": 0.31578875,
          "loss": 3.50006272,
          "volatility": 0.00112096,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 96.81572603,
          "drawdown": 0.0335464,
          "realized": -3.18427397,
          "buys": 11,
          "sells": 11,
          "wins": 1,
          "fees": 0.4191749,
          "open": 0
        },
        "bands": {
          "benchmark": 93.64239774,
          "gain": 0.44492079,
          "loss": 4.0783786,
          "volatility": 0.00114469,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 96.36654219,
          "drawdown": 0.03874008,
          "realized": -3.63345781,
          "buys": 11,
          "sells": 11,
          "wins": 2,
          "fees": 0.41183838,
          "open": 0
        },
        "breakout": {
          "benchmark": 93.64239774,
          "gain": 0.31578875,
          "loss": 3.56545848,
          "volatility": 0.00102013,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 96.75033028,
          "drawdown": 0.03411609,
          "realized": -3.24966972,
          "buys": 10,
          "sells": 10,
          "wins": 1,
          "fees": 0.38701735,
          "open": 0
        },
        "candles": {
          "benchmark": 93.64239774,
          "gain": 0.92971116,
          "loss": 0.49708214,
          "volatility": 0.00061799,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 100.43262902,
          "drawdown": 0.0125804,
          "realized": 0.43262902,
          "buys": 2,
          "sells": 2,
          "wins": 1,
          "fees": 0.08051314,
          "open": 0
        },
        "fib": {
          "benchmark": 93.64239774,
          "gain": 0.92971116,
          "loss": 0,
          "volatility": 0.00048861,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 100.92971116,
          "drawdown": 0.00547507,
          "realized": 0.92971116,
          "buys": 1,
          "sells": 1,
          "wins": 1,
          "fees": 0.04097068,
          "open": 0
        },
        "doubleBottom": {
          "benchmark": 93.64239774,
          "gain": 0.31578875,
          "loss": 1.54262764,
          "volatility": 0.00082936,
          "firstClose": 1655341200000,
          "lastClose": 1656633600000,
          "equity": 98.77316111,
          "drawdown": 0.01675896,
          "realized": -1.22683889,
          "buys": 6,
          "sells": 6,
          "wins": 1,
          "fees": 0.22738054,
          "open": 0
        }
      }
    },
    {
      "month": "2023-01",
      "selected": "daily",
      "train": [
        [
          "hourly",
          100.66219719,
          20
        ],
        [
          "current",
          100.9473469,
          18
        ],
        [
          "short",
          100.9473469,
          18
        ],
        [
          "daily",
          100.9641682,
          17
        ],
        [
          "vwap",
          100.9473469,
          18
        ],
        [
          "bands",
          100.31777127,
          14
        ],
        [
          "breakout",
          100.53120205,
          16
        ],
        [
          "candles",
          100.13190027,
          3
        ],
        [
          "fib",
          100.84696267,
          4
        ],
        [
          "doubleBottom",
          99.88175232,
          7
        ]
      ],
      "test": {
        "hourly": {
          "benchmark": 106.88101336,
          "gain": 3.62243569,
          "loss": 4.30700143,
          "volatility": 0.00113502,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 99.31543426,
          "drawdown": 0.02277666,
          "realized": -0.68456574,
          "buys": 19,
          "sells": 19,
          "wins": 6,
          "fees": 0.76007551,
          "open": 0
        },
        "current": {
          "benchmark": 106.88101336,
          "gain": 2.26204939,
          "loss": 2.87574317,
          "volatility": 0.00086979,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 99.38630622,
          "drawdown": 0.02519276,
          "realized": -0.61369378,
          "buys": 12,
          "sells": 12,
          "wins": 4,
          "fees": 0.47986617,
          "open": 0
        },
        "short": {
          "benchmark": 106.88101336,
          "gain": 2.26204939,
          "loss": 2.87574317,
          "volatility": 0.00086979,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 99.38630622,
          "drawdown": 0.02519276,
          "realized": -0.61369378,
          "buys": 12,
          "sells": 12,
          "wins": 4,
          "fees": 0.47986617,
          "open": 0
        },
        "daily": {
          "benchmark": 106.88101336,
          "gain": 2.26204939,
          "loss": 2.87574317,
          "volatility": 0.00086979,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 99.38630622,
          "drawdown": 0.02519276,
          "realized": -0.61369378,
          "buys": 12,
          "sells": 12,
          "wins": 4,
          "fees": 0.47986617,
          "open": 0
        },
        "vwap": {
          "benchmark": 106.88101336,
          "gain": 2.26204939,
          "loss": 2.87574317,
          "volatility": 0.00086979,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 99.38630622,
          "drawdown": 0.02519276,
          "realized": -0.61369378,
          "buys": 12,
          "sells": 12,
          "wins": 4,
          "fees": 0.47986617,
          "open": 0
        },
        "bands": {
          "benchmark": 106.88101336,
          "gain": 1.61869698,
          "loss": 2.18384772,
          "volatility": 0.00082776,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 99.43484926,
          "drawdown": 0.02008114,
          "realized": -0.56515074,
          "buys": 10,
          "sells": 10,
          "wins": 3,
          "fees": 0.39983468,
          "open": 0
        },
        "breakout": {
          "benchmark": 106.88101336,
          "gain": 0.72538947,
          "loss": 1.9395445,
          "volatility": 0.000584,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 98.78584496,
          "drawdown": 0.01869648,
          "realized": -1.21415504,
          "buys": 8,
          "sells": 8,
          "wins": 2,
          "fees": 0.31910495,
          "open": 0
        },
        "candles": {
          "benchmark": 106.88101336,
          "gain": 0.26658837,
          "loss": 0.15901206,
          "volatility": 0.00010568,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 100.10757631,
          "drawdown": 0.00159012,
          "realized": 0.10757631,
          "buys": 2,
          "sells": 2,
          "wins": 1,
          "fees": 0.08018776,
          "open": 0
        },
        "fib": {
          "benchmark": 106.88101336,
          "gain": 0.26658837,
          "loss": 0.77738164,
          "volatility": 0.00030568,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 99.48920673,
          "drawdown": 0.00777382,
          "realized": -0.51079327,
          "buys": 3,
          "sells": 3,
          "wins": 1,
          "fees": 0.11960882,
          "open": 0
        },
        "doubleBottom": {
          "benchmark": 106.88101336,
          "gain": 1.86051583,
          "loss": 1.49774386,
          "volatility": 0.00077545,
          "firstClose": 1673874000000,
          "lastClose": 1675209600000,
          "equity": 100.36277197,
          "drawdown": 0.01317011,
          "realized": 0.36277197,
          "buys": 7,
          "sells": 7,
          "wins": 3,
          "fees": 0.28064342,
          "open": 0
        }
      }
    },
    {
      "month": "2024-03",
      "selected": "bands",
      "train": [
        [
          "hourly",
          101.19533116,
          25
        ],
        [
          "current",
          102.15985835,
          23
        ],
        [
          "short",
          102.15985835,
          23
        ],
        [
          "daily",
          102.15985835,
          23
        ],
        [
          "vwap",
          102.15985835,
          23
        ],
        [
          "bands",
          103.56597038,
          19
        ],
        [
          "breakout",
          101.40182754,
          22
        ],
        [
          "candles",
          99.88659021,
          3
        ],
        [
          "fib",
          100.86755299,
          3
        ],
        [
          "doubleBottom",
          100.76515079,
          9
        ]
      ],
      "test": {
        "hourly": {
          "benchmark": 104.89943588,
          "gain": 3.86102845,
          "loss": 2.3532874,
          "volatility": 0.00106588,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 101.56963609,
          "drawdown": 0.02331864,
          "realized": 1.50774105,
          "buys": 15,
          "sells": 13,
          "wins": 7,
          "fees": 0.55370144,
          "open": 2
        },
        "current": {
          "benchmark": 104.89943588,
          "gain": 0.68339589,
          "loss": 1.67739359,
          "volatility": 0.0007124,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 99.02354491,
          "drawdown": 0.01916986,
          "realized": -0.9939977,
          "buys": 9,
          "sells": 7,
          "wins": 3,
          "fees": 0.31928529,
          "open": 2
        },
        "short": {
          "benchmark": 104.89943588,
          "gain": 0.68339589,
          "loss": 1.67739359,
          "volatility": 0.0007124,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 99.02354491,
          "drawdown": 0.01916986,
          "realized": -0.9939977,
          "buys": 9,
          "sells": 7,
          "wins": 3,
          "fees": 0.31928529,
          "open": 2
        },
        "daily": {
          "benchmark": 104.89943588,
          "gain": 0.57325201,
          "loss": 1.3221978,
          "volatility": 0.00047461,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 99.26859683,
          "drawdown": 0.01339777,
          "realized": -0.74894579,
          "buys": 7,
          "sells": 5,
          "wins": 2,
          "fees": 0.2394505,
          "open": 2
        },
        "vwap": {
          "benchmark": 104.89943588,
          "gain": 0.68339589,
          "loss": 1.67739359,
          "volatility": 0.0007124,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 99.02354491,
          "drawdown": 0.01916986,
          "realized": -0.9939977,
          "buys": 9,
          "sells": 7,
          "wins": 3,
          "fees": 0.31928529,
          "open": 2
        },
        "bands": {
          "benchmark": 104.89943588,
          "gain": 0.67568184,
          "loss": 1.67739359,
          "volatility": 0.00069309,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 98.91411126,
          "drawdown": 0.01916986,
          "realized": -1.00171175,
          "buys": 8,
          "sells": 6,
          "wins": 2,
          "fees": 0.27923753,
          "open": 2
        },
        "breakout": {
          "benchmark": 104.89943588,
          "gain": 0.68339589,
          "loss": 1.67739359,
          "volatility": 0.0007124,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 99.02354491,
          "drawdown": 0.01916986,
          "realized": -0.9939977,
          "buys": 9,
          "sells": 7,
          "wins": 3,
          "fees": 0.31928529,
          "open": 2
        },
        "candles": {
          "benchmark": 104.89943588,
          "gain": 0.11014388,
          "loss": 0.68575132,
          "volatility": 0.00044425,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 99.42439256,
          "drawdown": 0.00981523,
          "realized": -0.57560744,
          "buys": 2,
          "sells": 2,
          "wins": 1,
          "fees": 0.0795039,
          "open": 0
        },
        "fib": {
          "benchmark": 104.89943588,
          "gain": 0,
          "loss": 0,
          "volatility": 0,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 100,
          "drawdown": 0,
          "realized": 0,
          "buys": 0,
          "sells": 0,
          "wins": 0,
          "fees": 0,
          "open": 0
        },
        "doubleBottom": {
          "benchmark": 104.89943588,
          "gain": 0.67568184,
          "loss": 0.46738987,
          "volatility": 0.0005071,
          "firstClose": 1710594000000,
          "lastClose": 1711929600000,
          "equity": 100.29774621,
          "drawdown": 0.00793243,
          "realized": 0.20829198,
          "buys": 4,
          "sells": 3,
          "wins": 2,
          "fees": 0.14032862,
          "open": 1
        }
      }
    },
    {
      "month": "2024-08",
      "selected": "candles",
      "train": [
        [
          "hourly",
          98.15757621,
          13
        ],
        [
          "current",
          99.14916957,
          10
        ],
        [
          "short",
          99.14916957,
          10
        ],
        [
          "daily",
          100,
          0
        ],
        [
          "vwap",
          99.14916957,
          10
        ],
        [
          "bands",
          99.52426799,
          7
        ],
        [
          "breakout",
          99.03258076,
          8
        ],
        [
          "candles",
          99.75322576,
          5
        ],
        [
          "fib",
          99.5236096,
          1
        ],
        [
          "doubleBottom",
          98.79397549,
          4
        ]
      ],
      "test": {
        "hourly": {
          "benchmark": 99.53096123,
          "gain": 2.99710703,
          "loss": 3.25027394,
          "volatility": 0.00080542,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 99.74683309,
          "drawdown": 0.0217742,
          "realized": -0.25316691,
          "buys": 18,
          "sells": 18,
          "wins": 9,
          "fees": 0.7204673,
          "open": 0
        },
        "current": {
          "benchmark": 99.53096123,
          "gain": 2.07724583,
          "loss": 1.25480941,
          "volatility": 0.00057067,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 100.82243642,
          "drawdown": 0.00947003,
          "realized": 0.82243642,
          "buys": 10,
          "sells": 10,
          "wins": 6,
          "fees": 0.40122366,
          "open": 0
        },
        "short": {
          "benchmark": 99.53096123,
          "gain": 2.07724583,
          "loss": 1.25480941,
          "volatility": 0.00057067,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 100.82243642,
          "drawdown": 0.00947003,
          "realized": 0.82243642,
          "buys": 10,
          "sells": 10,
          "wins": 6,
          "fees": 0.40122366,
          "open": 0
        },
        "daily": {
          "benchmark": 99.53096123,
          "gain": 0.64728697,
          "loss": 0.93305442,
          "volatility": 0.00047196,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 99.71423254,
          "drawdown": 0.00957427,
          "realized": -0.28576746,
          "buys": 6,
          "sells": 6,
          "wins": 3,
          "fees": 0.23995419,
          "open": 0
        },
        "vwap": {
          "benchmark": 99.53096123,
          "gain": 2.07724583,
          "loss": 1.25480941,
          "volatility": 0.00057067,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 100.82243642,
          "drawdown": 0.00947003,
          "realized": 0.82243642,
          "buys": 10,
          "sells": 10,
          "wins": 6,
          "fees": 0.40122366,
          "open": 0
        },
        "bands": {
          "benchmark": 99.53096123,
          "gain": 1.92733498,
          "loss": 1.8168332,
          "volatility": 0.00048927,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 100.11050178,
          "drawdown": 0.01048243,
          "realized": 0.11050178,
          "buys": 10,
          "sells": 10,
          "wins": 5,
          "fees": 0.40051101,
          "open": 0
        },
        "breakout": {
          "benchmark": 99.53096123,
          "gain": 1.04524782,
          "loss": 1.40043791,
          "volatility": 0.00055295,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 99.64480991,
          "drawdown": 0.0124794,
          "realized": -0.35519009,
          "buys": 9,
          "sells": 9,
          "wins": 4,
          "fees": 0.36000481,
          "open": 0
        },
        "candles": {
          "benchmark": 99.53096123,
          "gain": 0.54499788,
          "loss": 0.88377878,
          "volatility": 0.00034311,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 99.6612191,
          "drawdown": 0.00963361,
          "realized": -0.3387809,
          "buys": 3,
          "sells": 3,
          "wins": 1,
          "fees": 0.119781,
          "open": 0
        },
        "fib": {
          "benchmark": 99.53096123,
          "gain": 0.4653781,
          "loss": 0,
          "volatility": 0.00021599,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 100.4653781,
          "drawdown": 0.00030615,
          "realized": 0.4653781,
          "buys": 1,
          "sells": 1,
          "wins": 1,
          "fees": 0.04050588,
          "open": 0
        },
        "doubleBottom": {
          "benchmark": 99.53096123,
          "gain": 1.03199801,
          "loss": 0.5192949,
          "volatility": 0.00036905,
          "firstClose": 1723813200000,
          "lastClose": 1725148800000,
          "equity": 100.51270311,
          "drawdown": 0.0033745,
          "realized": 0.51270311,
          "buys": 4,
          "sells": 4,
          "wins": 2,
          "fees": 0.16067338,
          "open": 0
        }
      }
    }
  ]
};
